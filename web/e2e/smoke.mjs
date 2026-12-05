// 실제 오라클 + 서버 + 화면을 함께 띄운 상태에서 사용자가 하는 동작을 그대로 따라 한다.
// 사용: node e2e/smoke.mjs  (환경변수 BASE_URL, ORACLE_SERVICE, ORACLE_USER, ORACLE_PASSWORD, SHOT_DIR)
import { mkdirSync } from 'node:fs'
import { chromium } from 'playwright'

const BASE_URL = process.env.BASE_URL ?? 'http://localhost:5173'
const SERVICE = process.env.ORACLE_SERVICE ?? 'FREEPDB1'
const USER = process.env.ORACLE_USER ?? 'planner'
const PASSWORD = process.env.ORACLE_PASSWORD ?? 'planner'
// 관리자(SYSTEM) 비밀번호: 실제 실행 계획에 필요한 권한을 주는 단계에서만 쓴다
const ADMIN_PASSWORD = process.env.ORACLE_ADMIN_PASSWORD ?? 'sys_password'
const SHOT_DIR = process.env.SHOT_DIR ?? 'e2e-shots'
mkdirSync(SHOT_DIR, { recursive: true })

const results = []
let failed = 0

async function check(name, fn) {
  try {
    await fn()
    results.push(`PASS  ${name}`)
  } catch (e) {
    failed++
    const lines = String(e?.message ?? e).split('\n').map((l) => l.trim()).filter(Boolean)
    // 직접 쓴 검사(expect)의 메시지는 전부, Playwright 오류는 원인이 되는 줄만 보여 준다.
    const detail = e instanceof CheckError
      ? lines.slice(1, 16)
      : lines.filter((l) => /intercepts|element is|not stable|waiting for|resolved to|retrying/.test(l)).slice(0, 6)
    results.push(`FAIL  ${name}\n      ${lines[0]}${detail.length ? '\n      ' + detail.join('\n      ') : ''}`)
  }
}

class CheckError extends Error {}

function expect(cond, message) {
  if (!cond) throw new CheckError(message)
}

const browser = await chromium.launch()
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
const consoleErrors = []
page.on('console', (m) => m.type() === 'error' && consoleErrors.push(m.text()))
page.on('pageerror', (e) => consoleErrors.push(String(e)))

const header = page.getByRole('banner')
// 실행·커밋·롤백은 쿼리 입력창 왼쪽 위 툴바에 있다.
const tools = page.getByRole('toolbar', { name: '쿼리 실행' })
/** 프로필 공백·대소문자 검사 E2E가 세 DB에서 똑같이 기대하는 줄 */
const TEXT_CHECKS = "앞뒤에 공백이 있는 값: 2행 | 대소문자만 다른 값: 1묶음 (예: 'SEOUL' · 'Seoul')"
const resultPanel = page.getByRole('region', { name: '결과', exact: true })
const editor = page.locator('.cm-content')
const shot = (name) => page.screenshot({ path: `${SHOT_DIR}/${name}.png` })

// 실패 원인을 볼 수 있도록 대표 행 API의 최근 응답을 기억한다.
const sampleLog = []
page.on('response', async (r) => {
  if (!r.url().includes('/api/sample/')) return
  let body = ''
  try {
    body = await r.text()
  } catch {
    body = '(본문 없음)'
  }
  sampleLog.push(`${r.status()} ${r.url().split('/api/')[1]} ${r.request().postData() ?? ''} → ${body.slice(0, 400)}`)
  if (sampleLog.length > 8) sampleLog.shift()
})

/** 자동완성 목록의 이름들(설명 빼고) */
async function completionLabels() {
  const list = page.locator('.cm-tooltip-autocomplete li')
  await list.first().waitFor({ timeout: 5000 })
  return list.evaluateAll((items) => items.map((li) => li.querySelector('.cm-completionLabel')?.textContent ?? ''))
}

/** 실행 계획 버튼을 누르고 결과 칸의 실제 실행 계획(요약, 표의 줄들, 원문)을 돌려준다 */
async function planOf() {
  await tools.getByRole('button', { name: '실행 계획' }).click()
  const view = page.getByRole('region', { name: '결과', exact: true }).getByRole('region', { name: '실행 계획' })
  await view.getByRole('status').waitFor({ timeout: 60000 })
  return {
    view,
    summary: (await view.getByRole('status').innerText()).replace(/\s+/g, ' '),
    rows: (await view.locator('tbody tr').allInnerTexts()).map((t) => t.replace(/\s+/g, ' ').trim()),
    text: await view.locator('pre').first().textContent(),
  }
}

async function setSql(sql) {
  // 자동 완성 목록이 열려 있으면 편집기 위를 덮으므로 먼저 닫는다.
  if (await page.locator('.cm-tooltip-autocomplete').count()) await page.keyboard.press('Escape')
  // 긴 줄 때문에 입력창이 가로로 스크롤되면 내용의 왼쪽 위는 줄번호 영역 아래로 밀려 클릭할 수 없다. 초점을 직접 준다.
  await editor.focus()
  if (await page.locator('.cm-tooltip-autocomplete').count()) await page.keyboard.press('Escape')
  await page.keyboard.press('Control+A')
  await page.keyboard.insertText(sql)
}

/** 응답을 기다린다. 기다리기 전에 실패해도 처리되지 않은 거부로 실행 전체가 멈추지 않게 한다. */
function waitQuery() {
  const response = page.waitForResponse((r) => r.url().endsWith('/api/query'))
  response.catch(() => {})
  return response
}

/** 실행한다. DROP 등으로 실행 확인 창이 뜨면 '그래도 실행'을 누른다(이 호출 안에서만 본다). */
async function run(sql, how = 'button') {
  await setSql(sql)
  const response = waitQuery()
  let answered = false
  response.then(() => (answered = true), () => (answered = true))
  if (how === 'button') await tools.getByRole('button', { name: '실행', exact: true }).click()
  else await page.keyboard.press('Control+Enter')
  const confirm = page.getByRole('alertdialog', { name: '실행 확인' })
  for (const until = Date.now() + 30000; !answered && Date.now() < until; ) {
    if (await confirm.isVisible()) {
      await confirm.getByRole('button', { name: '그래도 실행' }).click()
      break
    }
    await page.waitForTimeout(50)
  }
  await response
  await page.waitForTimeout(150)
  return (await resultPanel.innerText()).trim()
}

async function cellTexts(rowIndex) {
  return resultPanel.locator('tbody tr').nth(rowIndex).locator('td').allInnerTexts()
}

await page.goto(BASE_URL)
await shot('01-initial')

// ── 1. 외부 DB 없이: 켜자마자 내장 H2 ─────────────────────────────
await check('시작하자마자 내장 H2에 연결됨', async () => {
  await header.getByText('내장 H2 · 오라클식').waitFor({ timeout: 15000 })
  expect(await tools.getByRole('button', { name: '실행', exact: true }).isEnabled(), '실행 버튼 비활성')
})

await check('H2: 테이블 만들기, 넣기, 커밋', async () => {
  await run('DROP TABLE IF EXISTS h2_orders')
  await run('DROP TABLE IF EXISTS h2_customers')
  let text = await run('CREATE TABLE h2_customers (customer_id VARCHAR2(10) PRIMARY KEY, name VARCHAR2(50))')
  expect(text.includes('실행되었습니다'), text)
  text = await run('CREATE TABLE h2_orders (order_id NUMBER PRIMARY KEY, customer_id VARCHAR2(10), amount NUMBER(10,2))')
  expect(text.includes('실행되었습니다'), text)
  text = await run("INSERT INTO h2_customers VALUES ('C01', '김하늘'), ('C02', '이도윤')")
  expect(text.includes('2행이 변경되었습니다'), text)
  text = await run("INSERT INTO h2_orders VALUES (1001, 'C01', 52000), (1002, 'C02', 18000.5), (1003, 'C09', 74000)")
  expect(text.includes('3행이 변경되었습니다'), text)
  await tools.getByRole('button', { name: '커밋' }).click()
  await page.getByRole('status').getByText('커밋했습니다').waitFor()
})

await check('H2: 오라클식 LEFT JOIN + NVL + DECODE + dual', async () => {
  const text = await run(`SELECT o.order_id, NVL(c.name, '(없음)') AS name, DECODE(o.customer_id, 'C01', 'VIP', '일반') AS grade
FROM h2_orders o LEFT JOIN h2_customers c ON o.customer_id = c.customer_id
ORDER BY o.order_id`)
  await shot('02-h2-left-join')
  expect(text.includes('3행'), text)
  const r3 = await cellTexts(2)
  expect(r3.join('|') === '3|1003|(없음)|일반', `3행: ${r3.join('|')}`)
  const d = await run('SELECT SYSDATE AS now FROM dual')
  expect(d.includes('1행'), d)
})

await check('H2: 롤백', async () => {
  await run("INSERT INTO h2_customers VALUES ('C03', '박서연')")
  await tools.getByRole('button', { name: '롤백' }).click()
  await page.getByRole('status').getByText('롤백했습니다').waitFor()
  await run('SELECT COUNT(*) AS cnt FROM h2_customers')
  const r = await cellTexts(0)
  expect(r[1] === '2', `롤백 후 ${r[1]}`)
})

await check('H2: 엑셀 한글 CSV(MS949) 가져오기', async () => {
  await page.getByLabel('CSV 파일 선택').setInputFiles('e2e/fixtures/orders-ms949.csv')
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('테이블 이름').waitFor()
  const info = await dialog.innerText()
  await shot('02b-import-preview')
  expect(info.includes('MS949 · 쉼표 구분 · 3행'), info)
  expect((await dialog.getByLabel('테이블 이름').inputValue()) === 'ORDERS_MS949', '테이블 이름')
  expect((await dialog.getByLabel('date 컬럼 이름').inputValue()) === 'DATE_', 'date 이름')
  expect((await dialog.getByLabel('주문번호 타입').inputValue()) === 'INTEGER', '주문번호 타입')
  expect((await dialog.getByLabel('금액 타입').inputValue()) === 'DECIMAL', '금액 타입')
  expect((await dialog.getByLabel('우편번호 타입').inputValue()) === 'TEXT', '우편번호 타입')
  await dialog.getByRole('button', { name: '가져오기' }).click()
  await page.getByRole('status').getByText('ORDERS_MS949 테이블을 만들고 3행을 넣었습니다').waitFor({ timeout: 15000 })
  const list = page.getByRole('region', { name: '테이블' })
  await list.getByRole('button', { name: /ORDERS_MS949/ }).click()
  await list.getByText('우편번호').waitFor()
  await shot('02c-table-list')
  await run('SELECT 주문번호, 고객ID, 금액, 우편번호 FROM orders_ms949 ORDER BY 주문번호')
  const r1 = await cellTexts(0)
  expect(r1.join('|') === '1|1|C01|52000|01234', `1행: ${r1.join('|')}`)
  const r3 = await cellTexts(2)
  expect(r3[4] === 'NULL', `3행 우편번호: ${r3[4]}`)
})

await check('같은 이름으로 다시 가져오면 오류를 보여 주고 창 유지', async () => {
  await page.getByLabel('CSV 파일 선택').setInputFiles('e2e/fixtures/orders-ms949.csv')
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('테이블 이름').waitFor()
  await dialog.getByRole('button', { name: '가져오기' }).click()
  const text = await dialog.getByRole('alert').innerText()
  expect(text.length > 0, '오류 없음')
  await dialog.getByRole('button', { name: '취소' }).click()
  await dialog.waitFor({ state: 'detached' })
})

// 관계도 상자: 머리(테이블 이름)가 정확히 일치하는 것만. 컬럼 이름(예: DEPTNO)에 걸리지 않게 한다.
const box = (scope, name, state = '') =>
  scope.locator(`.table-node${state}`).filter({ has: page.locator('.erd-head', { hasText: new RegExp(`^${name}$`) }) })

await check('H2: 외래 키와 값으로 관계 찾기, 묶음과 관계도', async () => {
  for (const sql of [
    'DROP TABLE IF EXISTS EMP', 'DROP TABLE IF EXISTS DEPT', 'DROP TABLE IF EXISTS R_ORDERS', 'DROP TABLE IF EXISTS R_CUSTOMERS',
    'CREATE TABLE DEPT(DEPTNO NUMBER PRIMARY KEY, DNAME VARCHAR2(20))',
    'CREATE TABLE EMP(EMPNO NUMBER PRIMARY KEY, DEPTNO NUMBER REFERENCES DEPT(DEPTNO))',
    'CREATE TABLE R_CUSTOMERS(CUSTOMER_ID VARCHAR2(5), NAME VARCHAR2(20))',
    "INSERT INTO R_CUSTOMERS VALUES ('C01','a'),('C02','b'),('C03','c'),('C04','d'),('C05','e'),('C06','f'),('C07','g'),('C08','h'),('C09','i'),('C10','j')",
    'CREATE TABLE R_ORDERS(ORDER_ID NUMBER, CUSTOMER_ID VARCHAR2(5))',
    "INSERT INTO R_ORDERS VALUES (1,'C01'),(2,'C02'),(3,'C03'),(4,'C04'),(5,'C05'),(6,'C06'),(7,'C07'),(8,'C08'),(9,'C09'),(10,'C99')",
  ]) {
    const text = await run(sql)
    expect(!text.includes('ORA-') && !text.includes('Error') && !text.includes('오류'), `${sql}: ${text}`)
  }
  await tools.getByRole('button', { name: '커밋' }).click()
  // 앞 단계에서 고른 테이블이 있으면 목록은 그 묶음만 보이므로 R_ORDERS를 먼저 고른다
  await page.getByRole('region', { name: '테이블' }).getByRole('button', { name: 'R_ORDERS', exact: true }).click({ timeout: 30000 })
  const relationList = page.getByRole('list', { name: '관계 목록' })
  const inferred = relationList.getByRole('button', { name: /R_ORDERS\.CUSTOMER_ID → R_CUSTOMERS\.CUSTOMER_ID/ })
  await inferred.waitFor({ timeout: 30000 })
  expect((await inferred.innerText()).includes('추정 90%'), await inferred.innerText())

  const list = page.getByRole('region', { name: '테이블' })
  await list.getByRole('button', { name: 'R_ORDERS', exact: true }).click()
  const panelScope = async (table) => {
    const line = page.getByRole('region', { name: '관계도' }).locator('.relation-scope')
    await line.waitFor()
    const t = await line.innerText()
    expect(t.startsWith(`${table}이(가) 속한 묶음의 관계 `), t)
  }
  const diagram = page.getByRole('group', { name: '관계도 그림' })
  await box(diagram, 'R_ORDERS', '.selected').waitFor()
  expect(await box(diagram, 'R_CUSTOMERS', '.linked').count() === 1, 'R_CUSTOMERS 강조 안 됨')
  expect(await box(diagram, 'DEPT').count() === 0, '다른 묶음의 DEPT가 관계도에 보임')
  // ERD: 상자 안에 관계 컬럼 줄, 선은 직각 + 까마귀발
  const orders = box(diagram, 'R_ORDERS')
  expect(await orders.locator('.erd-row.fk', { hasText: 'CUSTOMER_ID' }).count() === 1, 'R_ORDERS의 FK 줄이 없음')
  const line = diagram.locator('[data-relation="R_ORDERS.CUSTOMER_ID->R_CUSTOMERS.CUSTOMER_ID"]')
  await line.locator('.erd-foot').waitFor({ state: 'attached' })
  const d = await line.locator('.erd-line').getAttribute('d')
  expect(/^M [\d.-]+ [\d.-]+( L [\d.-]+ [\d.-]+)+$/.test(d ?? ''), `선 경로: ${d}`)
  expect((await list.innerText()).includes('연결된 묶음 · 2'), await list.innerText())
  // 관계 목록도 고른 묶음의 관계만
  await relationList.getByRole('button', { name: /EMP\.DEPTNO → DEPT\.DEPTNO/ }).waitFor({ state: 'detached' })
  expect(await relationList.getByRole('button', { name: /R_ORDERS\.CUSTOMER_ID → R_CUSTOMERS/ }).count() === 1, '관계 목록에 R_ORDERS 관계가 없음')
  await panelScope('R_ORDERS')
  await shot('02d-relations')

  // 다른 묶음의 테이블을 고르면 그 묶음만
  await list.getByRole('button', { name: 'EMP', exact: true }).click()
  await box(diagram, 'EMP', '.selected').waitFor()
  await box(diagram, 'R_ORDERS').waitFor({ state: 'detached' })
  expect(await box(diagram, 'DEPT', '.linked').count() === 1, 'EMP 묶음에 DEPT가 없음')
  const fk = relationList.getByRole('button', { name: /EMP\.DEPTNO → DEPT\.DEPTNO/ })
  await fk.waitFor({ timeout: 30000 })
  expect((await fk.innerText()).includes('외래 키'), await fk.innerText())
  expect(await relationList.getByRole('button', { name: /R_ORDERS\.CUSTOMER_ID/ }).count() === 0, 'EMP를 골랐는데 R_ORDERS 관계가 목록에 남음')
  await panelScope('EMP')
  await shot('02e-relations-other-group')

  // 크게 보기
  const panel = page.getByRole('region', { name: '관계도' })
  await panel.getByRole('button', { name: '관계도 크게 보기' }).click()
  const large = page.getByRole('dialog', { name: '관계도 크게 보기' })
  await box(large, 'DEPT').waitFor()
  await shot('02f-relations-large')
  await page.keyboard.press('Escape')
  await large.waitFor({ state: 'detached' })
  await list.getByRole('button', { name: 'R_ORDERS', exact: true }).click()
  await box(diagram, 'R_ORDERS', '.selected').waitFor()
})

await check('H2: 추정 관계 지우기와 직접 추가', async () => {
  const relationList = page.getByRole('list', { name: '관계 목록' })
  const panel = page.getByRole('region', { name: '관계도' })
  await relationList.getByRole('button', { name: /R_ORDERS\.CUSTOMER_ID → R_CUSTOMERS\.CUSTOMER_ID/ }).click()
  await panel.getByRole('button', { name: '이 관계 지우기' }).click()
  await relationList.getByRole('button', { name: /R_ORDERS\.CUSTOMER_ID → R_CUSTOMERS/ }).waitFor({ state: 'detached', timeout: 30000 })
  await panel.getByRole('button', { name: '관계 추가' }).click()
  await panel.getByLabel('참조하는 컬럼').selectOption('R_ORDERS.CUSTOMER_ID')
  await panel.getByLabel('참조되는 컬럼').selectOption('R_CUSTOMERS.CUSTOMER_ID')
  await panel.getByRole('button', { name: '추가', exact: true }).click()
  const manual = relationList.getByRole('button', { name: /R_ORDERS\.CUSTOMER_ID → R_CUSTOMERS\.CUSTOMER_ID/ })
  await manual.waitFor({ timeout: 30000 })
  expect((await manual.innerText()).includes('직접'), await manual.innerText())
})

await check('H2: 관계로 JOIN 쓰기 → 실행하면 짝 없는 행이 NULL', async () => {
  const relationList = page.getByRole('list', { name: '관계 목록' })
  const panel = page.getByRole('region', { name: '관계도' })
  const item = relationList.getByRole('button', { name: /R_ORDERS\.CUSTOMER_ID → R_CUSTOMERS\.CUSTOMER_ID/ })
  if ((await item.getAttribute('aria-pressed')) !== 'true') await item.click()
  await panel.getByRole('button', { name: '이 관계로 JOIN 쓰기' }).click()
  const sql = await editor.innerText()
  expect(sql.includes('FROM R_ORDERS r') && sql.includes('LEFT JOIN R_CUSTOMERS r2 ON r.CUSTOMER_ID = r2.CUSTOMER_ID'), sql)
  const response = waitQuery()
  await tools.getByRole('button', { name: '실행', exact: true }).click()
  await response
  await page.waitForTimeout(150)
  const text = (await resultPanel.innerText()).trim()
  expect(text.includes('10행'), text)
  expect((await resultPanel.locator('td.null').count()) >= 2, 'C99 주문의 고객 칸이 NULL이 아님')
})

await check('H2: 자동완성 — 관계로 찾은 ON 조건, 별칭 뒤 컬럼', async () => {
  await setSql('SELECT * FROM R_ORDERS o JOIN R_CUSTOMERS c ON o')
  await page.keyboard.press('Control+Space')
  let labels = await completionLabels()
  expect(labels[0] === 'o.CUSTOMER_ID = c.CUSTOMER_ID', `ON 뒤 첫 제안: ${labels.slice(0, 3).join(' / ')}`)
  // 목록이 막 열린 직후(75ms)의 Enter는 CodeMirror가 받지 않는다
  await page.waitForTimeout(150)
  await page.keyboard.press('Enter')
  expect((await editor.innerText()).includes('ON o.CUSTOMER_ID = c.CUSTOMER_ID'), await editor.innerText())
  await page.keyboard.type(' WHERE c.', { delay: 10 })
  labels = await completionLabels()
  expect(labels.includes('CUSTOMER_ID') && labels.includes('NAME'), `c. 뒤: ${labels.join(' / ')}`)
  await page.keyboard.press('Escape')
})

await check('H2: 실제 실행 계획 — EXPLAIN ANALYZE 원문 그대로, DML은 실행 후 되돌림', async () => {
  await setSql('SELECT * FROM h2_orders o JOIN h2_customers c ON o.customer_id = c.customer_id')
  const { summary, text } = await planOf()
  expect(summary.includes('문장을 실제로 실행해 DB가 쓴 실행 계획입니다') && summary.includes('EXPLAIN ANALYZE'), summary)
  // H2가 준 원문: 주문은 전체 읽기, 고객은 기본 키 인덱스, 실제로 읽은 수
  expect(text.includes('/* PUBLIC.H2_ORDERS.tableScan */') && /\/\* PUBLIC\.PRIMARY_KEY_\w+: CUSTOMER_ID = O\.CUSTOMER_ID \*\//.test(text), text)
  expect(text.includes('/* scanCount:'), text)
  await run('SELECT COUNT(*) AS n FROM h2_orders')
  const before = (await cellTexts(0))[1]
  await setSql('DELETE FROM h2_orders')
  const del = await planOf()
  expect(del.summary.includes('데이터를 바꾸는 문장이라 실행한 뒤 되돌렸습니다') && del.text.startsWith('DELETE FROM'), del.summary)
  await run('SELECT COUNT(*) AS n FROM h2_orders')
  expect((await cellTexts(0))[1] === before && Number(before) > 0, `되돌린 뒤 행 수 ${before} → ${(await cellTexts(0))[1]}`)
})

await check('H2: 0행이면 어느 조건에서 빠졌는지와 비슷한 실제 값을 보여 줌', async () => {
  await setSql("SELECT * FROM R_ORDERS o JOIN R_CUSTOMERS c ON o.CUSTOMER_ID = c.CUSTOMER_ID WHERE o.ORDER_ID < 5 AND c.NAME = 'A'")
  const box = page.getByRole('region', { name: '왜 0행인가요?' })
  await box.getByText('대소문자·앞뒤 공백만 다른 값').waitFor({ timeout: 15000 })
  const rows = (await box.getByRole('listitem').allInnerTexts()).map((t) => t.replace(/\s+/g, ' ').trim())
  expect(
    rows.join(' | ') === "R_ORDERS 10행 | INNER JOIN R_CUSTOMERS 9행 | WHERE o.ORDER_ID < 5 4행 | AND c.NAME = 'A' 0행 ← 여기서 모두 빠짐",
    rows.join(' | '),
  )
  const text = await box.innerText()
  expect(text.includes("c.NAME에 'A'는 없지만, 대소문자·앞뒤 공백만 다른 값이 있습니다: 'a' 1행"), text)
  // 결과가 있으면 사라진다
  await setSql("SELECT * FROM R_ORDERS o JOIN R_CUSTOMERS c ON o.CUSTOMER_ID = c.CUSTOMER_ID WHERE o.ORDER_ID < 5 AND c.NAME = 'a'")
  await box.waitFor({ state: 'detached', timeout: 10000 })
})

await check('H2: 결과 행을 누르면 어느 테이블의 어느 행에서 왔는지 보여 줌 (조인·그룹)', async () => {
  const canvas = page.getByRole('region', { name: '변화' })
  await setSql('SELECT o.ORDER_ID, c.NAME FROM R_ORDERS o LEFT JOIN R_CUSTOMERS c ON o.CUSTOMER_ID = c.CUSTOMER_ID ORDER BY o.ORDER_ID')
  await canvas.getByText('결과 행을 누르면 그 행이 어느 테이블의 어느 행에서 왔는지 보여 줍니다').waitFor({ timeout: 15000 })
  // 3번째 행: 주문 3 ↔ 고객 C03
  let panel = await pickResultRow(canvas, 2)
  expect((await panel.innerText()).includes('결과 3번째 행'), await panel.innerText())
  expect((await cellsOf(panel, 'R_ORDERS 출처 행')).join('|') === '3|C03', (await cellsOf(panel, 'R_ORDERS 출처 행')).join('|'))
  expect((await cellsOf(panel, 'R_CUSTOMERS 출처 행')).join('|') === 'C03|c', (await cellsOf(panel, 'R_CUSTOMERS 출처 행')).join('|'))
  // 주문 10은 고객 C99가 없다 → 짝 없이 NULL로 채워짐 (결과 표는 앞쪽 몇 행만 보이므로 맨 위로 올린다)
  await setSql('SELECT o.ORDER_ID, c.NAME FROM R_ORDERS o LEFT JOIN R_CUSTOMERS c ON o.CUSTOMER_ID = c.CUSTOMER_ID ORDER BY o.ORDER_ID DESC')
  panel = await pickResultRow(canvas, 0)
  expect((await panel.innerText()).includes('짝이 없어 NULL로 채워진 행입니다'), await panel.innerText())
  expect((await cellsOf(panel, 'R_ORDERS 출처 행')).join('|') === '10|C99', (await cellsOf(panel, 'R_ORDERS 출처 행')).join('|'))
  // 같은 행을 다시 누르면 패널이 닫힌다
  await canvas.getByRole('table', { name: '최종 결과' }).locator('tbody tr').nth(0).click()
  await canvas.getByRole('region', { name: '행 추적' }).waitFor({ state: 'detached', timeout: 5000 })
  // GROUP BY: 그룹 키로 줄을 모은다
  await setSql('SELECT customer_id, COUNT(*) AS n FROM R_ORDERS GROUP BY customer_id ORDER BY customer_id')
  panel = await pickResultRow(canvas, 0)
  expect((await panel.innerText()).includes('이 그룹을 이룬 1줄'), await panel.innerText())
  expect((await cellsOf(panel, 'R_ORDERS 출처 행')).join('|') === '1|C01', (await cellsOf(panel, 'R_ORDERS 출처 행')).join('|'))
  // 추적하지 않는 문장은 이유를 알린다
  await setSql('SELECT DISTINCT customer_id FROM R_ORDERS GROUP BY customer_id')
  await page.waitForTimeout(4000)
  const shown = await canvas.innerText()
  expect(/행 추적: GROUP BY와 DISTINCT/.test(shown), `GROUP BY+DISTINCT 행 추적 안내 없음 — 변화 칸: ${shown.replace(/\s+/g, ' ').slice(0, 1000)}`)
})

await check('H2: 테이블 프로필 — 전체 데이터로 센 NULL·서로 다른 값·최솟값·최댓값·평균과 자주 나오는 값', async () => {
  await withProfile(async () => {
    await run('CREATE TABLE PF(ID NUMBER, CITY VARCHAR2(10), AMOUNT NUMBER)')
    await run("INSERT INTO PF VALUES (1,'Seoul',100),(2,'Busan',200),(3,'Seoul',NULL),(4,NULL,300)")
    await tools.getByRole('button', { name: '커밋' }).click()
    const region = await openProfile('PF')
    const text = (await region.innerText()).replace(/\s+/g, ' ')
    expect(text.includes('4행 · 컬럼 3개') && text.includes('키 후보: ID'), text)
    const id = await profileCells(region, 'ID')
    expect(id[1] === '0 (0%)' && id[2] === '4' && id[3] === '1' && id[4] === '4' && id[5] === '2.5', id.join('|'))
    const city = await profileCells(region, 'CITY')
    expect(city[1] === '1 (25%)' && city[2] === '2' && city[3] === 'Busan' && city[4] === 'Seoul' && city[5] === '', city.join('|'))
    const amount = await profileCells(region, 'AMOUNT')
    expect(amount[1] === '1 (25%)' && amount[2] === '3' && amount[5] === '200', amount.join('|'))
    const lines = await profileValueLines(region, 'CITY')
    expect(lines.join(' | ') === 'Seoul 2행 (50%) | Busan 1행 (25%) | NULL 1행 (25%)', lines.join(' | '))
    const checks = (await region.getByRole('list', { name: 'CITY 값 검사' }).innerText()).replace(/\s+/g, ' ')
    expect(checks.includes('앞뒤에 공백이 있는 값: 없음') && checks.includes('대소문자만 다른 값: 없음'), checks)
    await closeProfile()
    // 공백·대소문자 검사: ' Busan', 'Busan '은 공백, Seoul·SEOUL은 대소문자만 다름
    await run('CREATE TABLE PT(NAME VARCHAR2(10))')
    await run("INSERT INTO PT VALUES ('Seoul'),('SEOUL'),(' Busan'),('Busan '),('Daegu')")
    await tools.getByRole('button', { name: '커밋' }).click()
    const found = await profileTextChecks('PT', 'NAME')
    expect(found === TEXT_CHECKS, found)
  })
})

await check('H2: 탭은 탭 줄에만, 기능 버튼은 그 아래 같은 자리 — 탭이 많아도 밀리지 않고 글자도 한 줄', async () => {
  const tablist = page.getByRole('tablist', { name: '쿼리 탭' })
  const runButton = tools.getByRole('button', { name: '실행', exact: true })
  const before = await runButton.boundingBox()
  for (let i = 0; i < 12; i++) await page.getByRole('button', { name: '새 쿼리 탭' }).click()
  try {
    const after = await runButton.boundingBox()
    expect(before && after && before.x === after.x && before.y === after.y, `탭을 늘리자 실행 버튼이 움직임: ${JSON.stringify({ before, after })}`)
    const tabsBox = await tablist.boundingBox()
    const toolsBox = await tools.boundingBox()
    expect(tabsBox && toolsBox && toolsBox.y >= tabsBox.y + tabsBox.height, `기능 버튼 줄이 탭 줄 아래가 아님: ${JSON.stringify({ tabsBox, toolsBox })}`)
    // 탭이 많아도 +와 방금 연 탭은 보인다(탭만 가로로 스크롤)
    const panel = await page.getByRole('region', { name: 'SQL 입력' }).boundingBox()
    const plus = await page.getByRole('button', { name: '새 쿼리 탭' }).boundingBox()
    expect(plus && panel && plus.x + plus.width <= panel.x + panel.width, `+ 버튼이 입력창 밖으로 밀림: ${JSON.stringify({ plus, panel })}`)
    const active = await tablist.getByRole('tab', { selected: true }).boundingBox()
    expect(active && tabsBox && active.x >= tabsBox.x - 1 && active.x + active.width <= tabsBox.x + tabsBox.width + 1, `방금 연 탭이 보이지 않음: ${JSON.stringify({ active, tabsBox })}`)
    // 버튼 높이는 고정이라, 글자가 두 줄로 꺾이면 내용이 버튼보다 높아진다. 도구 막대의 모든 버튼을 본다
    const sizes = await tools.getByRole('button').evaluateAll((els) => els.map((el) => ({ name: el.textContent.trim(), content: el.scrollHeight, box: el.clientHeight })))
    expect(sizes.length >= 6, `도구 버튼 ${sizes.length}개`)
    const wrapped = sizes.filter((x) => x.content > x.box)
    expect(wrapped.length === 0, `글자가 두 줄로 꺾인 버튼: ${JSON.stringify(wrapped)}`)
  } finally {
    while ((await tablist.getByRole('tab').count()) > 1) await tablist.getByRole('button', { name: /탭 닫기$/ }).last().click()
  }
  const gutter = await page.locator('.cm-gutters').evaluate((el) => getComputedStyle(el).backgroundColor)
  expect(!/rgba\(0, 0, 0, 0\)|transparent/.test(gutter), `줄 번호 칸 바탕이 투명: ${gutter}`)
})

await check('H2: SQL 정렬 — 절마다 줄을 나눠 들여 쓰고, 문자열은 그대로', async () => {
  await setSql("select id, city from pf where city = 'a  b' and id=1")
  await tools.getByRole('button', { name: '정렬' }).click()
  const text = await editor.innerText()
  expect(text === "select\n  id,\n  city\nfrom\n  pf\nwhere\n  city = 'a  b'\n  and id = 1", JSON.stringify(text))
})

await check('H2: 쿼리 탭 — 탭마다 SQL을 따로, 결과 비교는 DB가 전체 행을 순서와 상관없이', async () => {
  const text = await compareQueries('SELECT city FROM pf ORDER BY id', 'SELECT city FROM pf WHERE id <> 1 ORDER BY id DESC')
  expect(text.includes('두 결과가 다릅니다') && /기준\(쿼리 \d+\) 4행 · 비교\(쿼리 \d+\) 3행 · 같은 행 3행/.test(text) && text.includes('기준에만 1행') && text.includes('비교에만 0행'), text)
  // Seoul은 기준에 2번, 비교에 1번
  expect(/Seoul 2 1/.test(text), text)
  // 새 탭을 닫으면 처음 탭의 SQL이 그대로 돌아온다
  expect((await editor.innerText()) === 'SELECT city FROM pf ORDER BY id', await editor.innerText())
  const same = await compareQueries('SELECT id, city FROM pf', 'SELECT id, city FROM pf ORDER BY city DESC')
  expect(same.includes('두 결과가 같습니다') && same.includes('같은 행 4행'), same)
})

await check('H2: 바인드 변수 — 실행할 때 값을 묻고 ?로 넘김, 1,000행 넘는 결과의 다음 페이지·전체 행 수도 같은 값으로', async () => {
  const text = await runAsking('SELECT X AS n FROM SYSTEM_RANGE(1, 2500) WHERE X > :min ORDER BY X', '바인드 변수 입력', ['100'])
  await resultPanel.getByText('전체 2,400행').waitFor({ timeout: 15000 })
  const first = (await resultPanel.locator('tbody tr').first().locator('td:not(.rownum)').first().innerText()).trim()
  expect(first === '101', `첫 행 ${first} — ${text.slice(0, 300)}`)
  await resultPanel.getByRole('button', { name: '다음 페이지' }).click()
  await expectPoll(async () => (await resultPanel.locator('tbody tr').first().locator('td:not(.rownum)').first().innerText()).trim() === '1101', '다음 페이지 첫 행 1101')
})

await check('H2: 입력하는 대로 변화 캔버스가 바뀜 (FROM → LEFT JOIN → 테이블 → ON → INNER)', async () => {
  const canvas = page.getByRole('region', { name: '변화' })
  const typeMore = async (text) => {
    await page.keyboard.type(text, { delay: 10 })
    if (await page.locator('.cm-tooltip-autocomplete').count()) await page.keyboard.press('Escape')
  }
  await setSql('SELECT * FROM R_ORDERS o')
  const orders = canvas.getByRole('table', { name: 'R_ORDERS 대표 행' })
  await orders.waitFor({ timeout: 10000 })
  await page.waitForFunction(() => document.querySelectorAll('[aria-label="R_ORDERS 대표 행"] tbody tr:not(.skeleton)').length === 5, null, { timeout: 10000 })

  await typeMore(' LEFT JOIN')
  await canvas.getByText('조인할 테이블 입력 대기').waitFor({ timeout: 5000 })

  await typeMore(' R_CUSTOMERS c')
  await canvas.getByRole('table', { name: 'R_CUSTOMERS 대표 행' }).waitFor({ timeout: 10000 })
  await canvas.getByText('ON 조건 입력 대기').waitFor({ timeout: 5000 })

  await typeMore(' ON o.CUSTOMER_ID = c.CUSTOMER_ID')
  const combined = canvas.getByRole('table', { name: '합쳐진 테이블 LEFT JOIN 결과' })
  await combined.waitFor({ timeout: 10000 })
  const combinedText = await combined.innerText()
  expect(combinedText.includes('C99') && combinedText.includes('NULL'), [combinedText, ...sampleLog].join('\n'))
  expect((await canvas.locator('[data-link="null"]').count()) === 1, 'NULL 행으로 가는 점선이 1개가 아님')
  expect((await canvas.locator('[data-link="match"]').count()) >= 1, '짝 연결선이 없음')
  const customers = await canvas.getByRole('table', { name: 'R_CUSTOMERS 대표 행' }).innerText()
  expect(customers.trim().split('\n').pop().includes('NULL'), customers)
  await shot('02e-live-left-join')

  await setSql('SELECT * FROM R_ORDERS o INNER JOIN R_CUSTOMERS c ON o.CUSTOMER_ID = c.CUSTOMER_ID')
  await canvas.getByRole('table', { name: '합쳐진 테이블 INNER JOIN 결과' }).waitFor({ timeout: 10000 })
  await page.waitForFunction(() => document.querySelectorAll('[data-link="null"]').length === 0, null, { timeout: 5000 })
  // 짝 없는 행은 미끄러지며 사라지는 애니메이션이 끝난 뒤 표에서 빠진다.
  const innerGone = await page
    .waitForFunction(
      () => !document.querySelector('[aria-label="합쳐진 테이블 INNER JOIN 결과"]')?.textContent?.includes('C99'),
      null,
      { timeout: 3000 },
    )
    .then(() => true, () => false)
  const inner = await canvas.getByRole('table', { name: '합쳐진 테이블 INNER JOIN 결과' }).innerText()
  expect(innerGone && !inner.includes('C99'), inner)
})

await check('H2: WHERE를 쓰면 걸러질 준비, 조건이 완성되면 맞지 않는 행이 빠짐', async () => {
  const canvas = page.getByRole('region', { name: '변화' })
  const status = canvas.locator('.live-status')
  await setSql('SELECT * FROM R_ORDERS o WHERE')
  await canvas.getByText('WHERE 조건 입력 대기').waitFor({ timeout: 10000 })
  await page.keyboard.type(' o.ORDER_ID > 3', { delay: 10 })
  if (await page.locator('.cm-tooltip-autocomplete').count()) await page.keyboard.press('Escape')
  await canvas.getByText(/대표 행 5개 중 3개가 조건에 맞지 않아 빠졌습니다/).waitFor({ timeout: 10000 })
  await page.waitForFunction(() => document.querySelectorAll('[aria-label="R_ORDERS 대표 행"] tbody tr').length === 2, null, { timeout: 5000 })
  const kept = await canvas.getByRole('table', { name: 'R_ORDERS 대표 행' }).innerText()
  expect(!/\b1\tC01\b/.test(kept) && kept.includes('C04') && kept.includes('C05'), [kept, ...sampleLog].join('\n'))

  await setSql('SELECT * FROM R_ORDERS o LEFT JOIN R_CUSTOMERS c ON o.CUSTOMER_ID = c.CUSTOMER_ID WHERE c.NAME IS NULL')
  await canvas.getByText(/대표 행 \d+개 중 \d+개가 조건에 맞지 않아 빠졌습니다/).waitFor({ timeout: 10000 })
  await page.waitForFunction(
    () => document.querySelectorAll('[aria-label="합쳐진 테이블 LEFT JOIN 결과"] tbody tr').length === 1,
    null,
    { timeout: 5000 },
  ).catch(() => {})
  const combined = await canvas.getByRole('table', { name: '합쳐진 테이블 LEFT JOIN 결과' }).innerText()
  const rows = combined.trim().split('\n').slice(1)
  expect(rows.length === 1 && rows[0].includes('C99'), [combined, await status.innerText(), ...sampleLog].join('\n'))
  await shot('02f-live-where')
})

await check('H2: ORDER BY를 쓰면 행이 DB가 정한 순서로, SELECT 컬럼은 강조·나머지 흐림', async () => {
  const canvas = page.getByRole('region', { name: '변화' })
  const table = canvas.getByRole('table', { name: 'R_ORDERS 대표 행' })
  await setSql('SELECT o.ORDER_ID FROM R_ORDERS o ORDER BY')
  await canvas.getByText('ORDER BY 기준 입력 대기').waitFor({ timeout: 10000 })
  await page.keyboard.type(' o.ORDER_ID DESC', { delay: 10 })
  if (await page.locator('.cm-tooltip-autocomplete').count()) await page.keyboard.press('Escape')
  await canvas.getByText('대표 행을 ORDER BY o.ORDER_ID DESC 순서로 놓았습니다').waitFor({ timeout: 10000 })
  await page.waitForTimeout(700) // 행이 자리를 옮기는 애니메이션
  const ids = await table.locator('tbody tr').evaluateAll((trs) => trs.map((tr) => tr.querySelector('td')?.textContent))
  expect(JSON.stringify(ids) === JSON.stringify(['5', '4', '3', '2', '1']), [JSON.stringify(ids), ...sampleLog].join('\n'))
  const picked = await table.getByRole('columnheader', { name: 'ORDER_ID' }).getAttribute('class')
  const dim = await table.getByRole('columnheader', { name: 'CUSTOMER_ID' }).getAttribute('class')
  expect(picked?.includes('col-picked') && dim?.includes('col-dim'), `${picked} / ${dim}`)
  await shot('02h-live-order-select')

  // 조인: 짝 없는 행도 같은 줄에서, NULLS FIRST면 고객 이름이 NULL인 행이 맨 앞
  await setSql('SELECT * FROM R_ORDERS o LEFT JOIN R_CUSTOMERS c ON o.CUSTOMER_ID = c.CUSTOMER_ID ORDER BY c.NAME NULLS FIRST')
  await canvas.getByText(/대표 행을 ORDER BY c\.NAME NULLS FIRST 순서로 놓았습니다/).waitFor({ timeout: 10000 })
  await page.waitForTimeout(700)
  const first = await canvas.getByRole('table', { name: '합쳐진 테이블 LEFT JOIN 결과' }).locator('tbody tr').first().innerText()
  expect(first.includes('C99'), [first, ...sampleLog].join('\n'))

  // 위치 번호는 SELECT 항목으로, 없는 번호는 이유를 보여 준다
  await setSql('SELECT o.ORDER_ID FROM R_ORDERS o ORDER BY 2')
  await canvas.getByText('ORDER BY 2: SELECT에 2번째 항목이 없습니다').waitFor({ timeout: 10000 })
})

await check('H2: GROUP BY를 쓰면 같은 값끼리 모이고 그룹마다 한 행, HAVING은 빠지는 그룹을 지움', async () => {
  const canvas = page.getByRole('region', { name: '변화' })
  await setSql('SELECT SUBSTR(o.CUSTOMER_ID, 1, 2) AS grp, COUNT(*) FROM R_ORDERS o GROUP BY SUBSTR(o.CUSTOMER_ID, 1, 2)')
  await canvas.getByText(/GROUP BY: 전체 2개 그룹 중 2개를 보여 줍니다/).waitFor({ timeout: 10000 })
  await page.waitForTimeout(600)
  const result = canvas.getByRole('table', { name: '그룹 결과' })
  const rows = await result.locator('tbody tr').allInnerTexts()
  expect(rows.length === 2 && rows[0].includes('C0') && rows[0].includes('9행 → 1행') && rows[1].includes('C9'), [JSON.stringify(rows), ...sampleLog].join('\n'))
  const members = await canvas.getByRole('table', { name: 'R_ORDERS 대표 행' }).locator('tbody tr').evaluateAll((trs) => trs.map((tr) => tr.className))
  expect(members.length === 4 && members.slice(0, 3).every((c) => c.includes('grp-0')) && members[3].includes('grp-1'), JSON.stringify(members))
  await shot('02i-live-group')

  await page.keyboard.type(' HAVING COUNT(*) > 1', { delay: 10 })
  if (await page.locator('.cm-tooltip-autocomplete').count()) await page.keyboard.press('Escape')
  await canvas.getByText('HAVING: 보여 준 그룹 2개 중 1개가 빠졌습니다').waitFor({ timeout: 10000 })
  const dropped = await result.locator('tbody tr.dropped').innerText()
  expect(dropped.includes('C9'), dropped)

  await setSql('SELECT COUNT(*) FROM R_ORDERS')
  await canvas.getByText('집계 함수만 있어 모든 행(10행)이 한 행으로 접힙니다').waitFor({ timeout: 10000 })
})

await check('H2: 계산 컬럼·CASE는 DB가 대표 행마다 계산해 SELECT 결과에 새 컬럼으로', async () => {
  const canvas = page.getByRole('region', { name: '변화' })
  await setSql("SELECT o.ORDER_ID, o.ORDER_ID * 100 AS big, CASE WHEN o.ORDER_ID > 4 THEN 'late' ELSE 'early' END AS flag FROM R_ORDERS o WHERE o.ORDER_ID > 2")
  await canvas.getByText('SELECT: 새로 계산한 컬럼 2개(big, flag)는 DB가 대표 행마다 계산한 값입니다').waitFor({ timeout: 10000 })
  const result = canvas.getByRole('table', { name: 'SELECT 결과' })
  const rows = await result.locator('tbody tr').allInnerTexts()
  const flat = rows.map((r) => r.split('\t').map((c) => c.trim()).join('|'))
  expect(JSON.stringify(flat) === JSON.stringify(['3|300|early', '4|400|early', '5|500|late']), [JSON.stringify(flat), ...sampleLog].join('\n'))
  const fresh = await result.locator('th.col-new').allInnerTexts()
  expect(JSON.stringify(fresh) === JSON.stringify(['big', 'flag']), JSON.stringify(fresh))
  await shot('02k-live-computed')
})

await check('H2: DISTINCT는 같은 값의 행을 같은 색으로 묶어 한 행으로 합침', async () => {
  const canvas = page.getByRole('region', { name: '변화' })
  await setSql('SELECT DISTINCT SUBSTR(o.CUSTOMER_ID, 1, 2) AS head FROM R_ORDERS o')
  await canvas.getByText('DISTINCT: 같은 값의 행이 한 행으로 합쳐집니다. 중복을 뺀 결과는 전체 2행입니다').waitFor({ timeout: 10000 })
  await page.waitForTimeout(600)
  const rows = await canvas.getByRole('table', { name: '중복 제거 결과' }).locator('tbody tr').allInnerTexts()
  expect(rows.length === 2 && rows[0].includes('C0') && rows[0].includes('9행 → 1행') && rows[1].includes('C9'), [JSON.stringify(rows), ...sampleLog].join('\n'))
  await shot('02l-live-distinct')
})

await check('H2: FETCH FIRST·OFFSET·ROWNUM은 실제 결과 순서에서 남는 행과 잘리는 행을 보여 줌', async () => {
  const canvas = page.getByRole('region', { name: '변화' })
  const result = canvas.getByRole('table', { name: '행 개수 제한 결과' })
  const firstCells = async () => (await result.locator('tbody tr').allInnerTexts()).map((r) => r.split('\t').map((c) => c.trim()))

  await setSql('SELECT o.ORDER_ID FROM R_ORDERS o ORDER BY o.ORDER_ID DESC FETCH FIRST 3 ROWS ONLY')
  await canvas.getByText('FETCH: 전체 10행 중 앞의 3행만 남고 나머지는 잘립니다').waitFor({ timeout: 10000 })
  let rows = await firstCells()
  expect(JSON.stringify(rows) === JSON.stringify([['1', '10'], ['2', '9'], ['3', '8'], ['4', '7'], ['5', '6']]), [JSON.stringify(rows), ...sampleLog].join('\n'))
  expect((await result.locator('tbody tr.tone-cut').count()) === 2, '잘린 행 2개가 아님')
  await shot('02m-live-fetch')

  await setSql('SELECT o.ORDER_ID FROM R_ORDERS o ORDER BY o.ORDER_ID OFFSET 2 ROWS FETCH NEXT 2 ROWS ONLY')
  await canvas.getByText('FETCH: 전체 10행 중 앞의 2행을 건너뛰고 다음 2행만 남습니다').waitFor({ timeout: 10000 })
  expect((await result.locator('tbody tr.tone-skip').count()) === 2, '건너뛴 행 2개가 아님')

  // ROWNUM은 ORDER BY보다 먼저: 읽은 순서로 3행을 고른 뒤 정렬한다.
  await setSql('SELECT o.ORDER_ID FROM R_ORDERS o WHERE ROWNUM <= 3 ORDER BY o.ORDER_ID DESC')
  await canvas.getByText('ROWNUM: WHERE를 통과한 행에 읽은 순서대로 번호를 붙여 3행만 남깁니다').waitFor({ timeout: 10000 })
  await canvas.getByText(/ORDER BY는 ROWNUM으로 자른 뒤에 남은 행만 정렬합니다/).waitFor()
  const sorted = await canvas.getByRole('table', { name: 'ROWNUM 뒤 ORDER BY 결과' }).locator('tbody tr').allInnerTexts()
  expect(JSON.stringify(sorted.map((r) => r.trim())) === JSON.stringify(['3', '2', '1']), [JSON.stringify(sorted), ...sampleLog].join('\n'))
  await shot('02n-live-rownum')
})

/** 캔버스 상태 줄에 '확인할 수 없습니다' 같은 오류가 없는지 */
async function noCanvasError(canvas) {
  const status = await canvas.locator('.live-status').innerText()
  expect(!/확인할 수 없습니다|계산할 수 없습니다|실행할 수 없습니다/.test(status), [status, ...sampleLog].join('\n'))
}

await check('H2: CROSS JOIN·USING·AND 조건·셀프 조인·세 테이블 조인을 DB가 짝지음', async () => {
  const canvas = page.getByRole('region', { name: '변화' })
  await setSql('SELECT * FROM R_ORDERS o CROSS JOIN R_CUSTOMERS c')
  await canvas.getByText(/CROSS JOIN: 조건 없이 왼쪽의 모든 행이/).waitFor({ timeout: 10000 })
  await canvas.getByRole('table', { name: '합쳐진 테이블 CROSS JOIN 결과' }).locator('tbody tr').nth(4).waitFor({ timeout: 10000 })
  await shot('02o-live-cross')

  await setSql('SELECT * FROM R_ORDERS o LEFT JOIN R_CUSTOMERS c USING (CUSTOMER_ID)')
  await canvas.getByText(/USING \(CUSTOMER_ID\): 두 쪽의 CUSTOMER_ID 값이 같은 행끼리/).waitFor({ timeout: 10000 })
  const using = await canvas.getByRole('table', { name: '합쳐진 테이블 LEFT JOIN 결과' }).innerText()
  expect(using.includes('C99') && using.includes('NULL'), [using, ...sampleLog].join('\n'))

  await setSql('SELECT * FROM R_ORDERS o JOIN R_CUSTOMERS c ON o.CUSTOMER_ID = c.CUSTOMER_ID AND o.ORDER_ID > 5')
  await canvas.getByText('ON 조건을 DB가 행 쌍마다 판정해 짝을 정했습니다').waitFor({ timeout: 10000 })
  // 앞 조인의 행이 사라지는 움직임이 끝난 뒤 읽는다.
  await page.waitForTimeout(600)
  const and = await canvas.getByRole('table', { name: '합쳐진 테이블 INNER JOIN 결과' }).locator('tbody tr').allInnerTexts()
  expect(and.length > 0 && and.every((r) => Number(r.split('\t')[0]) > 5), [JSON.stringify(and), ...sampleLog].join('\n'))
  await noCanvasError(canvas)

  await setSql('SELECT * FROM R_ORDERS o JOIN R_CUSTOMERS c ON o.CUSTOMER_ID = c.CUSTOMER_ID JOIN R_ORDERS p ON p.ORDER_ID = o.ORDER_ID + 1')
  await canvas.getByText('앞에서 이은 결과(R_ORDERS ⋈ R_CUSTOMERS)에 R_ORDERS을(를) INNER JOIN으로 잇습니다').waitFor({ timeout: 10000 })
  await canvas.getByText(/셀프 조인: R_ORDERS을\(를\) o, p\(으\)로/).waitFor()
  await page.waitForTimeout(600)
  const left = canvas.getByRole('table', { name: 'R_ORDERS ⋈ R_CUSTOMERS 앞에서 이은 결과' })
  expect((await left.locator('thead th').count()) === 4, '앞에서 이은 결과의 컬럼이 4개가 아님')
  const chain = await canvas.getByRole('table', { name: '합쳐진 테이블 INNER JOIN 결과' }).locator('tbody tr').allInnerTexts()
  const ok = chain.length > 0 && chain.every((r) => {
    const c = r.split('\t').map((x) => x.trim())
    return Number(c[4]) === Number(c[0]) + 1
  })
  expect(ok, [JSON.stringify(chain), ...sampleLog].join('\n'))
  await noCanvasError(canvas)
  await shot('02p-live-three-tables')
})

await check('H2: 서브쿼리 — IN은 먼저 실행한 결과, EXISTS는 상관 안내, 인라인 뷰는 테이블처럼, 스칼라는 행마다', async () => {
  const canvas = page.getByRole('region', { name: '변화' })
  await setSql("SELECT * FROM R_ORDERS o WHERE o.CUSTOMER_ID IN (SELECT c.CUSTOMER_ID FROM R_CUSTOMERS c WHERE c.NAME IN ('a', 'b'))")
  await canvas.getByText('IN (서브쿼리): DB가 서브쿼리를 먼저 실행한 결과 2행 중 하나와 같은 값을 가진 행만 남습니다').waitFor({ timeout: 10000 })
  expect((await canvas.getByRole('table', { name: 'IN 서브쿼리 결과' }).locator('tbody tr').count()) === 2, 'IN 서브쿼리 결과가 2행이 아님')
  await canvas.getByText('대표 행 5개 중 3개가 조건에 맞지 않아 빠졌습니다').waitFor({ timeout: 10000 })
  await shot('02q-live-in-subquery')

  await setSql('SELECT * FROM R_CUSTOMERS c WHERE NOT EXISTS (SELECT 1 FROM R_ORDERS o WHERE o.CUSTOMER_ID = c.CUSTOMER_ID)')
  await canvas.getByText(/상관 서브쿼리\(NOT EXISTS\): 바깥 행마다/).waitFor({ timeout: 10000 })
  await canvas.getByText('대표 행 중 조건에 맞는 행이 없습니다').waitFor({ timeout: 10000 })

  await setSql('SELECT * FROM (SELECT CUSTOMER_ID, COUNT(*) AS N FROM R_ORDERS GROUP BY CUSTOMER_ID) v JOIN R_CUSTOMERS c ON c.CUSTOMER_ID = v.CUSTOMER_ID')
  await canvas.getByText('인라인 뷰: FROM 속 서브쿼리를 DB가 먼저 실행한 결과(전체 10행)를 테이블처럼 씁니다').waitFor({ timeout: 10000 })
  await canvas.getByRole('table', { name: '합쳐진 테이블 INNER JOIN 결과' }).locator('tbody tr').first().waitFor({ timeout: 10000 })
  await noCanvasError(canvas)
  await shot('02r-live-inline-view')

  await setSql('SELECT c.NAME, (SELECT COUNT(*) FROM R_ORDERS o WHERE o.CUSTOMER_ID = c.CUSTOMER_ID) AS cnt FROM R_CUSTOMERS c')
  await canvas.getByText(/스칼라 서브쿼리는 행마다 DB가 실행해 값 하나를 돌려줍니다/).waitFor({ timeout: 10000 })
  const scalar = await canvas.getByRole('table', { name: 'SELECT 결과' }).locator('tbody tr').allInnerTexts()
  expect(scalar.length === 5 && scalar.every((r) => r.trim().endsWith('1')), [JSON.stringify(scalar), ...sampleLog].join('\n'))
  expect((await canvas.getByRole('table', { name: '그룹 결과' }).count()) === 0, '스칼라 서브쿼리 속 COUNT를 GROUP BY로 봄')
})

await check('H2: WITH·MINUS·분석 함수·ROLLUP을 DB가 계산', async () => {
  const canvas = page.getByRole('region', { name: '변화' })
  await setSql('WITH big AS (SELECT * FROM R_ORDERS WHERE ORDER_ID > 5) SELECT * FROM big b JOIN R_CUSTOMERS c ON c.CUSTOMER_ID = b.CUSTOMER_ID')
  await canvas.getByText('WITH big: WITH에 정의한 쿼리를 DB가 먼저 실행한 결과(전체 5행)를 테이블처럼 씁니다').waitFor({ timeout: 10000 })
  await canvas.getByRole('table', { name: '합쳐진 테이블 INNER JOIN 결과' }).locator('tbody tr').first().waitFor({ timeout: 10000 })
  await page.waitForTimeout(600)
  const withRows = await canvas.getByRole('table', { name: '합쳐진 테이블 INNER JOIN 결과' }).locator('tbody tr').allInnerTexts()
  expect(withRows.length > 0 && withRows.every((r) => Number(r.split('\t')[0]) > 5), [JSON.stringify(withRows), ...sampleLog].join('\n'))
  await noCanvasError(canvas)
  await shot('02s-live-with')

  await setSql('SELECT CUSTOMER_ID FROM R_ORDERS MINUS SELECT CUSTOMER_ID FROM R_CUSTOMERS')
  await canvas.getByText(/MINUS: 첫째 SELECT에서 둘째 SELECT에도 있는 행을 뺍니다\. 흐린 행이 빠지는 행입니다\. 결과 1행/).waitFor({ timeout: 10000 })
  expect((await canvas.getByRole('table', { name: 'MINUS 결과' }).innerText()).includes('C99'), 'MINUS 결과에 C99가 없음')
  expect((await canvas.getByRole('table', { name: '1번째 SELECT 결과' }).locator('tbody tr.tone-dim').count()) > 0, '빠지는 행이 흐리지 않음')
  await shot('02t-live-minus')

  await setSql('SELECT o.ORDER_ID, ROW_NUMBER() OVER (PARTITION BY SUBSTR(o.CUSTOMER_ID, 1, 2) ORDER BY o.ORDER_ID DESC) AS rn FROM R_ORDERS o')
  await canvas.getByText(/ROW_NUMBER … OVER: 같은 SUBSTR\(o\.CUSTOMER_ID, 1, 2\)끼리\(파티션 2개\)/).waitFor({ timeout: 10000 })
  await page.waitForTimeout(600)
  const win = await canvas.getByRole('table', { name: '분석 함수 결과' }).locator('tbody tr').allInnerTexts()
  // C0 파티션: 9, 8, … 순서로 1, 2, … / C9 파티션: 10이 1
  const cells = win.map((r) => r.split('\t').map((x) => x.trim()))
  const ok = cells.length === 10 && cells.some((c) => c[0] === '10' && c[1] === '1') && cells.some((c) => c[0] === '9' && c[1] === '1') && cells.some((c) => c[0] === '1' && c[1] === '9')
  expect(ok, [JSON.stringify(win), ...sampleLog].join('\n'))
  await shot('02u-live-window')

  await setSql('SELECT SUBSTR(o.CUSTOMER_ID, 1, 2), COUNT(*) FROM R_ORDERS o GROUP BY ROLLUP(SUBSTR(o.CUSTOMER_ID, 1, 2))')
  await canvas.getByText(/ROLLUP: 앞 기준부터 차례로 하나씩 빼며 소계를 내고 마지막에 총계를 DB가 전체 데이터로 계산했습니다\. 결과 3행/).waitFor({ timeout: 10000 })
  const total = canvas.getByRole('table', { name: '그룹 결과' }).locator('tbody tr.tone-total')
  expect((await total.innerText()).includes('총계') && (await total.innerText()).includes('10'), [await total.innerText(), ...sampleLog].join('\n'))
  await shot('02v-live-rollup')
})

await check('H2: 단계 그림이 없는 문법도 최종 결과 표가 바뀌고, 틀린 쿼리는 SQL 오류', async () => {
  const canvas = page.getByRole('region', { name: '변화' })
  await finalResult(canvas, "SELECT COUNT(*) AS n FROM h2_orders HAVING COUNT(*) > 0", '')
  await finalResult(canvas, "SELECT DISTINCT customer_id, COUNT(*) FROM h2_orders GROUP BY customer_id FETCH FIRST 1 ROWS ONLY", '')
  await sqlError(canvas, 'SELECT nope_column FROM h2_orders', /NOPE_COLUMN/i)
})

await check('H2: INSERT·UPDATE·DELETE는 입력 중 바뀔 행만 미리 보여 주고 데이터는 그대로', async () => {
  const canvas = page.getByRole('region', { name: '변화' })
  await setSql("DELETE FROM R_ORDERS WHERE CUSTOMER_ID = 'C99'")
  await canvas.getByText('1행이 삭제됩니다. 실행 버튼을 눌러야 실제로 반영됩니다').waitFor({ timeout: 10000 })
  const del = await canvas.getByRole('table', { name: 'R_ORDERS 지워질 행' }).locator('tbody tr').allInnerTexts()
  expect(del.length === 1 && del[0].includes('10'), JSON.stringify(del))
  await shot('02j-preview-delete')

  await setSql("UPDATE R_ORDERS o SET CUSTOMER_ID = 'X' || o.CUSTOMER_ID WHERE o.ORDER_ID <= 2")
  await canvas.getByText('2행이 바뀝니다. 실행 버튼을 눌러야 실제로 반영됩니다').waitFor({ timeout: 10000 })
  const changed = await canvas.getByRole('table', { name: 'R_ORDERS 바뀔 행' }).locator('td.changed').allInnerTexts()
  expect(changed.includes('C01 → XC01') && changed.includes('C02 → XC02'), JSON.stringify(changed))
  await shot('02k-preview-update')

  await setSql('INSERT INTO R_ORDERS (ORDER_ID) VALUES (11), (12)')
  await canvas.getByText('2행이 추가됩니다. 실행 버튼을 눌러야 실제로 반영됩니다').waitFor({ timeout: 10000 })
  const added = await canvas.getByRole('table', { name: 'R_ORDERS 추가될 행' }).locator('tbody tr').allInnerTexts()
  expect(added.length === 2 && added.every((r) => r.includes('기본값')), JSON.stringify(added))

  await run('SELECT COUNT(*) AS N, MIN(CUSTOMER_ID) AS FIRST_ID FROM R_ORDERS')
  const r = await cellTexts(0)
  expect(r[1] === '10' && r[2] === 'C01', `미리보기 뒤 데이터: ${r.join('|')}`)
})

await check('H2: WHERE 없는 DELETE는 실행 전에 묻고, 취소하면 아무것도 바뀌지 않음', async () => {
  await setSql('DELETE FROM R_ORDERS')
  await tools.getByRole('button', { name: '실행', exact: true }).click()
  const dialog = page.getByRole('alertdialog', { name: '실행 확인' })
  await dialog.waitFor({ timeout: 5000 })
  const text = await dialog.innerText()
  expect(text.includes('WHERE가 없어 모든 행이 지워집니다'), text)
  await shot('02l-confirm-delete')
  await dialog.getByRole('button', { name: '취소' }).click()
  await resultPanel.getByText('실행을 취소했습니다').waitFor({ timeout: 5000 })
  await run('SELECT COUNT(*) AS N FROM R_ORDERS')
  expect((await cellTexts(0))[1] === '10', '취소했는데 행이 지워짐')
})

await check('H2: GROUP BY와 함께 쓴 DISTINCT·행 개수 제한·분석 함수, GROUP BY 없는 HAVING도 그룹 표 위에', async () => {
  const canvas = page.getByRole('region', { name: '변화' })
  await setSql('SELECT customer_id, COUNT(*) FROM h2_orders GROUP BY customer_id ORDER BY customer_id FETCH FIRST 1 ROWS ONLY')
  await canvas.getByText(/FETCH FIRST 1: 정렬한 그룹 중 앞의 1개만 남고 나머지는 잘립니다.*최종 1행/).waitFor({ timeout: 15000 })
  await setSql('SELECT DISTINCT COUNT(*) FROM h2_orders GROUP BY customer_id')
  await canvas.getByText(/^DISTINCT: 보여 준 그룹/).waitFor({ timeout: 15000 })
  await setSql('SELECT customer_id, COUNT(*), RANK() OVER (ORDER BY COUNT(*) DESC) AS rk FROM h2_orders GROUP BY customer_id')
  await canvas.getByText(/분석 함수 rk: 그룹으로 접은 결과 행을 놓고 계산합니다/).waitFor({ timeout: 15000 })
  const heads = await canvas.getByRole('table', { name: '그룹 결과' }).locator('th').allInnerTexts()
  expect(heads.some((h) => h.trim() === 'rk'), heads.join('|'))
  await setSql('SELECT 1 FROM h2_orders HAVING COUNT(*) > 100')
  await canvas.getByText(/GROUP BY 없이 HAVING을 써서 모든 행\(\d+행\)이 한 그룹이 되고/).waitFor({ timeout: 15000 })
  await canvas.getByText('HAVING: 보여 준 그룹 1개 중 1개가 빠졌습니다').waitFor()  // DISTINCT만 쓰고 분석 함수: 행마다 먼저 계산한 표 → 그 값까지 같은 행을 합친 표
  await setSql('SELECT DISTINCT customer_id, COUNT(*) OVER (PARTITION BY customer_id) AS cnt FROM h2_orders')
  await canvas.getByText(/DISTINCT는 이 값을 계산한 다음에 중복을 뺍니다$/).waitFor({ timeout: 15000 })
  await canvas.getByText(/^DISTINCT: 분석 함수 값\(cnt\)까지 모두 같은 행이 한 행으로 합쳐집니다\. 중복을 뺀 결과는 전체 \d+행입니다$/).waitFor({ timeout: 15000 })
  const merged = await canvas.getByRole('table', { name: '중복 제거 결과' }).locator('th').allInnerTexts()
  expect(merged.map((h) => h.trim().toLowerCase()).join('|').startsWith('customer_id|cnt|'), merged.join('|'))
})

await check('H2: 전체 계산이 시간을 넘기는 큰 테이블은 1,000행씩 나눠 계산하고 구간을 넘김', async () => {
  const canvas = page.getByRole('region', { name: '변화' })
  await run('CREATE TABLE e2e_big AS SELECT X AS id, MOD(X, 10) AS v FROM SYSTEM_RANGE(1, 20000)')
  await page.waitForTimeout(800)
  await setSql('SELECT b.v, COUNT(*) FROM e2e_big b WHERE (SELECT COUNT(*) FROM e2e_big x WHERE x.v = b.v) > 0 GROUP BY b.v')
  const pager = canvas.getByRole('navigation', { name: 'E2E_BIG 구간' })
  await pager.getByText('1 / 20').waitFor({ timeout: 30000 })
  await canvas.getByText(/E2E_BIG를 1,000행씩 나눠 계산합니다: 지금 1~1,000행 \(전체 20,000행\)/).waitFor()
  // 최종 결과도 첫 테이블 자리만 구간으로 바꿔 다시 계산한다(구간으로도 시간을 넘기면 그렇게 알린다)
  await canvas.getByText(/E2E_BIG 1~1,000행 구간으로 계산 · \d+행|최종 결과: 이 구간으로도 정해 둔 시간 안에 끝나지 않아/).waitFor({ timeout: 30000 })
  expect(await canvas.getByText(/최종 결과: 전체 데이터로는/).count() === 0, '구간 계산 중인데 전체 데이터 안내가 남음')
  // 구간 안에서 그룹을 계산했다: v마다 100행
  await canvas.getByRole('table', { name: '그룹 결과' }).waitFor({ timeout: 15000 })
  const groupText = await canvas.getByRole('table', { name: '그룹 결과' }).innerText()
  expect(/100행 → 1행/.test(groupText), groupText)
  await pager.getByRole('button', { name: '다음 구간' }).click()
  await pager.getByText('2 / 20').waitFor({ timeout: 30000 })
  await canvas.getByText(/지금 1,001~2,000행/).waitFor({ timeout: 15000 })
  // 같은 테이블이면 구간을 이어 쓰고, 최종 결과도 그 구간으로 계산한다: 1,001~2,000행에서 v마다 100행
  await setSql('SELECT b.v, COUNT(*) AS n FROM e2e_big b GROUP BY b.v ORDER BY b.v')
  await canvas.getByText('E2E_BIG 1,001~2,000행 구간으로 계산 · 10행').waitFor({ timeout: 30000 })
  // 최종 결과 표는 앞의 몇 행만 보여 준다(전체 10행). 보이는 행은 모두 이 구간의 v마다 100행
  await canvas.getByText(/구간으로 계산 · 10행 중 앞의 \d+행/).waitFor()
  const finalRows = await canvas.getByRole('table', { name: '최종 결과' }).locator('tbody tr').allInnerTexts()
  expect(finalRows.length > 0 && finalRows.every((r) => r.trim().endsWith('100')), JSON.stringify(finalRows))
  await canvas.getByText(/위 숫자·그룹과 최종 결과는 이 구간의 값입니다$/).waitFor()
  await run('DROP TABLE e2e_big')
})

await check('H2: 구조를 바꾸는 문장도 실행하지 않고 바뀔 모습을 보여 줌', async () => {
  const canvas = page.getByRole('region', { name: '변화' })
  await setSql('ALTER TABLE h2_orders ADD CONSTRAINT fk_c FOREIGN KEY (customer_id) REFERENCES h2_customers (customer_id)')
  await canvas.getByText(/FOREIGN KEY \(CUSTOMER_ID\) → H2_CUSTOMERS \(CUSTOMER_ID\): \d+행 중 1행이 어겨 DB가 제약을 추가하지 않습니다/).waitFor({ timeout: 15000 })
  await canvas.getByRole('table', { name: 'H2_ORDERS 제약을 어기는 행' }).waitFor()
  await setSql("ALTER TABLE h2_orders ADD memo VARCHAR2(10) DEFAULT 'x'")
  await canvas.getByText(/ADD MEMO: 기존 \d+행의 새 컬럼은 DEFAULT 'x' 값\(x\)으로 채워집니다/).waitFor({ timeout: 15000 })
  await setSql('CREATE TABLE h2_copy AS SELECT * FROM h2_orders')
  await canvas.getByText(/SELECT 결과 \d+행을 그대로 담은 새 테이블 H2_COPY가 생깁니다/).waitFor({ timeout: 15000 })
  await setSql("MERGE INTO h2_customers t USING (SELECT 'C01' AS customer_id, 'X' AS name FROM dual UNION ALL SELECT 'C05', 'Y' FROM dual) s ON (t.customer_id = s.customer_id) WHEN MATCHED THEN UPDATE SET t.name = s.name WHEN NOT MATCHED THEN INSERT (customer_id, name) VALUES (s.customer_id, s.name)")
  await canvas.getByText(/MERGE: 짝이 맞는 1행은 바뀌고, 짝이 없는 1행은 새로 들어갑니다/).waitFor({ timeout: 15000 })
  await canvas.getByRole('table', { name: 'H2_CUSTOMERS MERGE 결과' }).waitFor()
  await setSql('TRUNCATE TABLE h2_orders')
  await canvas.getByRole('table', { name: 'H2_ORDERS 지워질 행' }).waitFor({ timeout: 15000 })
  await canvas.getByText(/TRUNCATE: 구조는 남기고 H2_ORDERS의 모든 행을 지웁니다/).waitFor()
  // (나) 실제로 실행해 보고 되돌리기
  await setSql('DELETE FROM h2_orders WHERE order_id = 1001')
  await canvas.getByRole('button', { name: '되돌리며 미리보기' }).click()
  await canvas.getByText(/실제로 실행해 본 결과\(모두 되돌렸습니다\): H2_ORDERS 3행 → 2행, 0행이 늘고 1행이 줄었습니다/).waitFor({ timeout: 15000 })
  await canvas.getByRole('table', { name: 'H2_ORDERS 줄어든 행' }).waitFor()
  await setSql('TRUNCATE TABLE h2_orders')
  expect(await canvas.getByRole('button', { name: '되돌리며 미리보기' }).isDisabled(), 'DDL은 되돌리며 미리보기를 끔')
  // 미리보기만 했으므로 데이터와 구조는 그대로
  const text = await run('SELECT COUNT(*) AS n FROM h2_orders')
  expect(/\b3\b/.test(text), text)
  const cols = await run("SELECT COUNT(*) AS n FROM information_schema.columns WHERE table_name = 'H2_ORDERS' AND column_name = 'MEMO'")
  expect(/\b0\b/.test(cols.split('\n').slice(-1)[0]), cols)
})

await check('H2: 데이터를 바꿀 수 있는 조건은 입력 중에 실행하지 않음', async () => {
  const canvas = page.getByRole('region', { name: '변화' })
  await setSql('SELECT * FROM R_ORDERS o WHERE o.ORDER_ID IN (SELECT ORDER_ID FROM FINAL TABLE (DELETE FROM R_ORDERS))')
  await canvas.getByText(/데이터를 바꿀 수 있는 조건\(DELETE\)/).waitFor({ timeout: 10000 })
  await page.waitForTimeout(600)
  const text = await run('SELECT COUNT(*) AS N FROM R_ORDERS')
  expect(text.includes('10'), text)
})

await check('화면: 페이지가 창보다 넓어지지 않음(넓은 캔버스는 안에서 스크롤)', async () => {
  await setSql('SELECT * FROM R_ORDERS o LEFT JOIN R_CUSTOMERS c ON o.CUSTOMER_ID = c.CUSTOMER_ID')
  await page.getByRole('region', { name: '변화' }).getByRole('table', { name: '합쳐진 테이블 LEFT JOIN 결과' }).waitFor({ timeout: 10000 })
  const size = await page.evaluate(() => ({ page: document.documentElement.scrollWidth, window: window.innerWidth }))
  expect(size.page <= size.window, `페이지 ${size.page}px > 창 ${size.window}px`)
  const relations = await page.getByRole('region', { name: '관계도' }).boundingBox()
  expect(relations && relations.x + relations.width <= size.window + 1, `관계도가 잘림: ${JSON.stringify(relations)}`)
  // 테이블 왼쪽 여백과 관계도 오른쪽 여백이 같아 가운데로 놓임(둘 다 비어 있지 않음)
  const tables = await page.getByRole('region', { name: '테이블' }).boundingBox()
  const left = Math.round(tables.x)
  const right = Math.round(size.window - (relations.x + relations.width))
  expect(left === right && left >= 8, `왼쪽 여백 ${left}px, 오른쪽 여백 ${right}px`)
})

await check('화면: 경계선을 끌어 영역 크기 조절, 새로고침해도 유지, 더블클릭하면 기본 크기', async () => {
  const editorPanel = page.getByRole('region', { name: 'SQL 입력' })
  const height = async () => Math.round((await editorPanel.boundingBox()).height)
  const before = await height()
  const handle = page.getByRole('separator', { name: '쿼리 입력창 높이 조절' })
  const box = await handle.boundingBox()
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 + 80, { steps: 8 })
  await page.mouse.up()
  const dragged = await height()
  expect(Math.abs(dragged - before - 80) <= 3, `끈 뒤 높이 ${before} → ${dragged}`)

  const side = page.getByRole('region', { name: '테이블' })
  const sideBefore = Math.round((await side.boundingBox()).width)
  await page.getByRole('separator', { name: '테이블 목록 너비 조절' }).focus()
  await page.keyboard.press('ArrowRight')
  const sideAfter = Math.round((await side.boundingBox()).width)
  expect(sideAfter > sideBefore, `키보드로 너비 ${sideBefore} → ${sideAfter}`)

  await page.waitForTimeout(300)
  await page.reload()
  await header.getByText('내장 H2 · 오라클식').waitFor({ timeout: 15000 })
  expect(Math.abs((await height()) - dragged) <= 3, `새로고침 뒤 높이 ${await height()} (기대 ${dragged})`)

  // 사용자처럼 선에서 2px 떨어진 곳(잡는 영역 안)을 더블클릭한다.
  for (const name of ['쿼리 입력창 높이 조절', '테이블 목록 너비 조절']) {
    const bb = await page.getByRole('separator', { name }).boundingBox()
    const horizontal = bb.width > bb.height
    await page.mouse.dblclick(horizontal ? bb.x + bb.width / 2 : bb.x + 2, horizontal ? bb.y + 2 : bb.y + bb.height / 2)
  }
  await page.waitForTimeout(200)
  expect(Math.abs((await height()) - before) <= 3, `더블클릭 뒤 높이 ${await height()} (기본 ${before})`)
  expect(Math.abs(Math.round((await side.boundingBox()).width) - sideBefore) <= 3, '테이블 목록 기본 너비로 돌아오지 않음')

  // 크기를 바꾼 뒤에도 입력창 클릭과 Ctrl+Enter 실행이 된다.
  const text = await run('SELECT 1 AS ONE FROM DUAL', 'keys')
  expect(text.includes('1행'), text)
})

/** 다 쓴 SELECT는 무엇이든 '최종 결과' 표가 DB 결과로 바뀌고, 미완성 안내는 없다. */
async function finalResult(canvas, sql, expected) {
  await setSql(sql)
  const table = canvas.getByRole('table', { name: '최종 결과' })
  await expectPoll(async () => {
    const body = (await table.locator('tbody').innerText().catch(() => '')).trim()
    return body.length > 0 && body.includes(expected)
  }, `${sql} → ${expected}`)
  const all = await canvas.innerText()
  expect(!/아직\s*(시각화|미리|계산|보여|확인할 수)|미완성/.test(all), all)
}


/** 최종 결과의 n번째(0부터) 행을 눌러 '행 추적' 패널을 연다. */
async function pickResultRow(canvas, index) {
  const rows = canvas.getByRole('table', { name: '최종 결과' }).locator('tbody tr')
  await rows.nth(index).waitFor({ timeout: 15000 })
  await rows.nth(index).click()
  const panel = canvas.getByRole('region', { name: '행 추적' })
  await panel.waitFor({ timeout: 15000 })
  await expectPoll(async () => !(await panel.innerText()).includes('찾는 중'), '행 추적 응답', 20000)
  return panel
}
async function cellsOf(panel, name) {
  return (await panel.getByRole('table', { name }).locator('tbody tr').first().locator('td').allInnerTexts()).map((t) => t.trim())
}


/** 테이블 목록에서 테이블을 펼쳐 '프로필 보기'를 누르고, DB가 다 센 프로필 영역을 돌려준다. */
async function openProfile(table) {
  const list = page.getByRole('region', { name: '테이블' })
  const button = list.getByRole('button', { name: new RegExp(`^${table}$`, 'i') })
  await button.waitFor({ timeout: 15000 })
  if ((await button.getAttribute('aria-expanded')) !== 'true') await button.click()
  // 다른 테이블이 펼쳐져 있어도 이 테이블의 것을 누른다
  await button.locator('xpath=..').getByRole('button', { name: '프로필 보기' }).click()
  const region = page.getByRole('region', { name: new RegExp(`^${table} 프로필$`, 'i') })
  await region.getByText(/DB가 전체 데이터로 정확히 셌습니다/).waitFor({ timeout: 60000 })
  return region
}
/** 프로필 표에서 그 컬럼 줄의 칸 글자: [이름·타입, NULL, 서로 다른 값, 최솟값, 최댓값, 평균] */
async function profileCells(region, column) {
  return (await region.getByRole('row', { name: column, exact: true }).locator('td').allInnerTexts()).map((t) => t.replace(/\s+/g, ' ').trim())
}
/** 컬럼을 펼쳐 자주 나오는 값 목록의 줄 글자 */
async function profileValueLines(region, column) {
  await region.getByRole('button', { name: column, exact: true }).click()
  const list = region.getByRole('list', { name: `${column} 자주 나오는 값` })
  await list.waitFor({ timeout: 30000 })
  return (await list.getByRole('listitem').allInnerTexts()).map((t) => t.replace(/\s+/g, ' ').trim())
}
/** 글자 컬럼을 펼쳤을 때 DB가 센 공백·대소문자 검사 줄 */
async function profileTextChecks(table, column) {
  const region = await openProfile(table)
  await region.getByRole('button', { name: column, exact: true }).click()
  const list = region.getByRole('list', { name: `${column} 값 검사` })
  await list.waitFor({ timeout: 30000 })
  const lines = (await list.getByRole('listitem').allInnerTexts()).map((t) => t.replace(/\s+/g, ' ').trim())
  await closeProfile()
  return lines.join(' | ')
}

/** 결과 비교: base를 실행해 기준으로 두고, 새 탭에서 other를 실행해 DB로 비교한 글을 돌려준다. 끝나면 기준을 지우고 새 탭을 닫는다 */
async function compareQueries(base, other) {
  const panel = page.getByRole('region', { name: '결과', exact: true })
  await run(base)
  await panel.getByRole('button', { name: '비교 기준으로' }).click()
  await page.getByRole('button', { name: '새 쿼리 탭' }).click()
  try {
    await run(other)
    await panel.getByRole('button', { name: '기준과 비교' }).click()
    const view = panel.getByRole('region', { name: '결과 비교' })
    const error = panel.locator('.result-error')
    await Promise.race([view.waitFor({ timeout: 60000 }), error.waitFor({ timeout: 60000 })])
    if (await error.count()) return `오류: ${await error.innerText()}`
    const text = (await view.innerText()).replace(/\s+/g, ' ')
    // 결과 창은 넘치면 감추므로, 다른 행 표의 맨 아래 행까지 스크롤해 볼 수 있어야 하고 컬럼 이름은 위에 붙어 있어야 한다
    const table = view.getByRole('table', { name: '다른 행' })
    if (await table.count()) {
      const last = table.locator('tbody tr').last()
      await last.scrollIntoViewIfNeeded()
      const box = await last.boundingBox()
      const area = await page.getByRole('region', { name: '결과', exact: true }).boundingBox()
      expect(box && area && box.y >= area.y && box.y + box.height <= area.y + area.height + 1, `다른 행 표의 마지막 행이 결과 창 밖: ${JSON.stringify({ box, area })}`)
      expect(await table.locator('th').first().isVisible(), '스크롤한 뒤 컬럼 이름이 보이지 않음')
    }
    return text
  } finally {
    const clear = panel.getByRole('button', { name: '비교 기준 지우기' })
    if (await clear.count()) await clear.click()
    const close = page.getByRole('tablist', { name: '쿼리 탭' }).getByRole('button', { name: /쿼리 \d+ 탭 닫기/ }).last()
    if ((await page.getByRole('tablist', { name: '쿼리 탭' }).getByRole('tab').count()) > 1) await close.click()
  }
}

/** 실행을 눌러, 뜨는 값 입력 창(바인드·치환·ACCEPT)에 값을 차례로 넣고 실행한다 */
async function runAsking(sql, title, values, how = '실행') {
  await setSql(sql)
  const response = waitQuery()
  await tools.getByRole('button', { name: how, exact: true }).click()
  const dialog = page.getByRole('dialog', { name: title })
  await dialog.waitFor({ timeout: 10000 })
  const boxes = dialog.locator('input')
  for (let i = 0; i < values.length; i++) await boxes.nth(i).fill(values[i])
  await dialog.getByRole('button', { name: '실행' }).click()
  await response
  await page.waitForTimeout(500)
  return (await resultPanel.innerText()).replace(/\s+/g, ' ')
}

async function closeProfile() {
  const close = page.getByRole('region', { name: '변화' }).getByRole('button', { name: '프로필 닫기' })
  if (await close.count()) await close.click()
}
/** 프로필 검사: 실패해도 프로필 탭을 닫아 뒤 검사가 변화 캔버스를 볼 수 있게 한다 */
async function withProfile(fn) {
  try {
    await fn()
  } finally {
    await closeProfile()
  }
}

async function expectPoll(fn, what, timeout = 15000) {
  const end = Date.now() + timeout
  while (Date.now() < end) {
    if (await fn()) return
    await page.waitForTimeout(250)
  }
  throw new Error(`기다려도 되지 않음: ${what}\n${sampleLog.join('\n')}`)
}

async function sqlError(canvas, sql, pattern) {
  await setSql(sql)
  await canvas.getByText(/^SQL 오류: /).first().waitFor({ timeout: 15000 })
  const text = await canvas.getByText(/^SQL 오류: /).first().innerText()
  expect(pattern.test(text), text)
}

/** 결과 칸 아래 페이지 표시: 전체 페이지 수를 확인하고 다음 페이지로 넘겨 첫 행 번호와 값을 본다. */
async function checkPages(total, secondFirstValue) {
  const pages = Math.ceil(total / 1000)
  const nav = resultPanel.getByRole('navigation', { name: '결과 페이지' })
  await nav.getByText(`/ ${pages}`).waitFor({ timeout: 30000 })
  const summary = await resultPanel.innerText()
  expect(summary.includes(`전체 ${total.toLocaleString('ko-KR')}행`), summary)
  await nav.getByRole('button', { name: '다음 페이지' }).click()
  const firstRow = resultPanel.locator('table.grid tbody tr').first()
  for (const until = Date.now() + 15000; Date.now() < until; ) {
    const cells = (await firstRow.innerText()).split('\t').map((c) => c.trim())
    if (cells[0] === '1001') {
      expect(cells[1] === secondFirstValue, cells.join('|'))
      expect((await nav.getByRole('spinbutton', { name: '페이지 번호' }).inputValue()) === '2', 'page input')
      expect(await nav.getByRole('button', { name: '다음 페이지' }).isDisabled(), 'next disabled on last page')
      await nav.getByRole('button', { name: '이전 페이지' }).click()
      await page.waitForTimeout(300)
      expect((await firstRow.innerText()).trim().startsWith('1'), 'back to page 1')
      return
    }
    await page.waitForTimeout(200)
  }
  throw new Error(`2페이지로 넘어가지 않음: ${await resultPanel.innerText()}`)
}

async function switchEngine(radioName, fill) {
  await header.getByRole('button', { name: '엔진 변경' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('radio', { name: radioName }).check()
  if (fill) await fill(dialog)
  await dialog.getByRole('button', { name: '연결', exact: true }).click()
  return dialog
}

/**
 * 결과 칸의 10·100페이지 앞뒤, 맨 끝, 맨 처음 버튼. 첫 열이 1부터 1씩 늘어나는 결과에서
 * 누를 때마다 첫 행 번호·첫 값·페이지 입력이 기대한 페이지와 맞는지 본다.
 */
async function checkJumps(total) {
  const pages = Math.ceil(total / 1000)
  const nav = resultPanel.getByRole('navigation', { name: '결과 페이지' })
  await nav.getByText(`/ ${pages}`).waitFor({ timeout: 60000 })
  const firstRow = resultPanel.locator('table.grid tbody tr').first()
  const landOn = async (name, pageNo) => {
    await nav.getByRole('button', { name }).click()
    const want = String((pageNo - 1) * 1000 + 1)
    for (const until = Date.now() + 30000; Date.now() < until; ) {
      const cells = (await firstRow.innerText()).split('\t').map((c) => c.trim())
      if (cells[0] === want) {
        expect(cells[1] === want, `${name}: 첫 값 ${cells.join('|')}`)
        expect((await nav.getByRole('spinbutton', { name: '페이지 번호' }).inputValue()) === String(pageNo), `${name}: 페이지 입력`)
        return
      }
      await page.waitForTimeout(200)
    }
    throw new Error(`${name} → ${pageNo}페이지로 가지 않음: ${await firstRow.innerText()}`)
  }
  await landOn('10페이지 뒤', 11)
  await landOn('100페이지 뒤', 111)
  await landOn('10페이지 앞', 101)
  await landOn('100페이지 앞', 1)
  await landOn('마지막 페이지', pages)
  for (const name of ['다음 페이지', '10페이지 뒤', '100페이지 뒤', '마지막 페이지']) {
    expect(await nav.getByRole('button', { name }).isDisabled(), `마지막 페이지에서 ${name} 꺼짐`)
  }
  const last = await resultPanel.locator('table.grid tbody tr').last().innerText()
  expect(last.split('\t')[0].trim() === String(total), `마지막 행 ${last}`)
  await landOn('첫 페이지', 1)
}

// ── 2. 내장 DuckDB ────────────────────────────────────────────────
await check('DuckDB로 바꿔 분석 쿼리', async () => {
  await switchEngine(/내장 DuckDB/)
  await header.getByText('내장 DuckDB · 분석용').waitFor({ timeout: 15000 })
  await run('CREATE OR REPLACE TABLE sales AS SELECT i AS id, i % 3 AS grp, i * 1.5 AS amount FROM range(1, 1501) t(i)')
  const text = await run('SELECT grp, count(*) AS cnt, sum(amount) AS total FROM sales GROUP BY grp ORDER BY grp')
  await shot('03-duckdb')
  expect(text.includes('3행'), text)
  const r = await cellTexts(0)
  expect(r[2] === '500', `grp 0 count ${r.join('|')}`)
  await run('SELECT * FROM sales ORDER BY id')
  await checkPages(1500, '1001')
})

await check('DuckDB: 25만 행 결과를 10·100페이지씩, 맨 끝·맨 처음으로 넘김', async () => {
  await run('SELECT i AS n FROM range(1, 250001) t(i) ORDER BY i')
  await checkJumps(250000)
})

await check('DuckDB: UTF-8 CSV 가져와 집계', async () => {
  await page.getByLabel('CSV 파일 선택').setInputFiles('e2e/fixtures/sales.csv')
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('테이블 이름').waitFor()
  await dialog.getByLabel('테이블 이름').fill('region_sales')
  await dialog.getByRole('button', { name: '가져오기' }).click()
  await page.getByRole('status').getByText('REGION_SALES 테이블을 만들고 3행을 넣었습니다').waitFor({ timeout: 15000 })
  await run('SELECT region, sum(amount) AS total FROM region_sales GROUP BY region ORDER BY total DESC')
  const r = await cellTexts(0)
  expect(r.join('|') === '1|부산|20' || r.join('|') === '1|서울|15', `집계: ${r.join('|')}`)
})

await check('DuckDB: INSERT 미리보기(한 행짜리 테이블 없이 값 계산)', async () => {
  const canvas = page.getByRole('region', { name: '변화' })
  await setSql('INSERT INTO sales VALUES (2001, 2001 % 3, 2001 * 1.5)')
  await canvas.getByText('1행이 추가됩니다. 실행 버튼을 눌러야 실제로 반영됩니다').waitFor({ timeout: 10000 })
  const row = await canvas.locator('table[aria-label$="추가될 행"] tbody tr').first().innerText()
  expect(row.includes('2001') && row.includes('3001.5'), row)
})

await check('DuckDB: LIMIT도 DB가 센 남는 행 수로', async () => {
  const canvas = page.getByRole('region', { name: '변화' })
  await setSql('SELECT id, amount FROM sales ORDER BY amount DESC LIMIT 2')
  await canvas.getByText('LIMIT: 전체 1,500행 중 앞의 2행만 남고 나머지는 잘립니다').waitFor({ timeout: 10000 })
  const first = await canvas.getByRole('table', { name: '행 개수 제한 결과' }).locator('tbody tr').first().innerText()
  expect(first.includes('1500') && first.includes('2250'), [first, ...sampleLog].join('\n'))
})

await check('DuckDB: 최종 결과를 50행까지 펼치고 다시 6행으로 접음', async () => {
  const canvas = page.getByRole('region', { name: '변화' })
  await setSql('SELECT id FROM sales ORDER BY id')
  const final = canvas.getByRole('table', { name: '최종 결과' })
  await canvas.getByText('전체 1,500행 중 앞의 6행').waitFor({ timeout: 15000 })
  await canvas.getByRole('button', { name: '50행까지 보기' }).click()
  await canvas.getByText('전체 1,500행 중 앞의 50행').waitFor({ timeout: 15000 })
  expect((await final.locator('tbody tr').count()) === 50, '50행')
  expect((await final.locator('tbody tr').nth(49).innerText()).trim() === '50', await final.locator('tbody tr').nth(49).innerText())
  // 다른 쿼리를 써도 펼친 채. 바로 앞 결과도 같은 제목이라, 첫 행이 새 결과(1500)로 바뀔 때까지 기다린다.
  await setSql('SELECT id FROM sales ORDER BY id DESC')
  await page.waitForFunction(
    () => document.querySelector('table[aria-label="최종 결과"] tbody tr')?.textContent?.trim() === '1500',
    null,
    { timeout: 15000 },
  )
  await canvas.getByText('전체 1,500행 중 앞의 50행').waitFor({ timeout: 15000 })
  expect((await final.locator('tbody tr').count()) === 50, '내림차순도 50행')
  await canvas.getByRole('button', { name: '6행만 보기' }).click()
  await canvas.getByText('전체 1,500행 중 앞의 6행').waitFor({ timeout: 15000 })
})

await check('DuckDB: 되돌리며 미리보기(세이브포인트 없이 트랜잭션째), 커밋하지 않은 변경이 있으면 거절', async () => {
  const canvas = page.getByRole('region', { name: '변화' })
  await tools.getByRole('button', { name: '커밋' }).click()
  await page.waitForTimeout(500)
  await setSql('DELETE FROM sales WHERE id <= 10')
  await canvas.getByRole('button', { name: '되돌리며 미리보기' }).click()
  await canvas.getByText(/실제로 실행해 본 결과\(모두 되돌렸습니다\): sales 1,?500행 → 1,?490행/i).waitFor({ timeout: 15000 })
  await run('SELECT count(*) AS n FROM sales')
  expect((await cellTexts(0))[1] === '1500', `되돌린 뒤 행 수 ${(await cellTexts(0)).join('|')}`)
  // 커밋하지 않은 변경이 있으면 그 변경까지 지워지므로 거절한다
  await run('INSERT INTO sales VALUES (9999, 0, 1)')
  await setSql('DELETE FROM sales WHERE id <= 20')
  await canvas.getByRole('button', { name: '되돌리며 미리보기' }).click()
  await canvas.getByText(/되돌리며 미리보기 오류: 커밋하지 않은 변경이 있어 되돌리며 미리보기를 할 수 없습니다/).waitFor({ timeout: 15000 })
  await run('SELECT count(*) AS n FROM sales')
  expect((await cellTexts(0))[1] === '1501', `거절한 뒤 행 수 ${(await cellTexts(0)).join('|')}`)
  await tools.getByRole('button', { name: '롤백' }).click()
  await page.waitForTimeout(500)
})

await check('DuckDB: 커밋하지 않은 변경이 있으면 변화 칸이 커밋된 데이터로 계산한다고 알리고, 롤백하면 지움', async () => {
  const canvas = page.getByRole('region', { name: '변화' })
  const note = canvas.getByText(/커밋하지 않은 변경이 있어 변화 칸은 커밋된 데이터로 계산합니다/)
  expect(!(await note.isVisible()), '변경 전부터 알림이 보임')
  await run('INSERT INTO sales VALUES (9998, 0, 1)')
  await note.waitFor({ timeout: 10000 })
  // 결과 칸은 커밋하지 않은 행까지(1,501행), 변화 칸은 커밋된 데이터(1,500행): 알림이 그 차이를 설명한다
  await run('SELECT count(*) AS n FROM sales')
  expect((await cellTexts(0))[1] === '1501', `결과 칸 ${(await cellTexts(0)).join('|')}`)
  await canvas.locator('[data-final-result] tbody td', { hasText: /^1,?500$/ }).first().waitFor({ timeout: 15000 })
  await tools.getByRole('button', { name: '롤백' }).click()
  await note.waitFor({ state: 'detached', timeout: 10000 })
})

await check('DuckDB: 실제 실행 계획 — 연산자마다 실제 행 수, DML은 실행 후 되돌림', async () => {
  await setSql('SELECT * FROM sales WHERE id <= 10')
  const { view, rows, summary } = await planOf()
  expect(summary.includes('EXPLAIN (ANALYZE, FORMAT json)'), summary)
  expect(await view.getByRole('columnheader', { name: 'operator_cardinality' }).isVisible(), '실제 행 수 열이 없음')
  // 표 읽는 단계: 대상 sales, 조건, 실제로 나온 10행
  expect(rows.some((r) => r.includes('SEQ_SCAN') && r.includes('sales') && r.includes('Filters:') && / 10 /.test(` ${r} `)), rows.join(' | '))
  await setSql('DELETE FROM sales WHERE id <= 10')
  const del = await planOf()
  expect(del.summary.includes('실행한 뒤 되돌렸습니다') && del.rows.some((r) => r.includes('DELETE')), del.summary)
  await run('SELECT count(*) AS n FROM sales')
  expect((await cellTexts(0))[1] === '1500', `되돌린 뒤 ${(await cellTexts(0)).join('|')}`)
})

await check('DuckDB: USING과 인라인 뷰도 DuckDB가 판정', async () => {
  const canvas = page.getByRole('region', { name: '변화' })
  await setSql('SELECT * FROM sales s JOIN (SELECT grp, COUNT(*) AS n FROM sales GROUP BY grp) g USING (grp)')
  await canvas.getByText('인라인 뷰: FROM 속 서브쿼리를 DB가 먼저 실행한 결과(전체 3행)를 테이블처럼 씁니다').waitFor({ timeout: 15000 })
  await canvas.getByText(/USING \(grp\): 두 쪽의 grp 값이 같은 행끼리/).waitFor({ timeout: 15000 })
  await page.waitForTimeout(600)
  const rows = await canvas.getByRole('table', { name: '합쳐진 테이블 INNER JOIN 결과' }).locator('tbody tr').allInnerTexts()
  expect(rows.length > 0 && rows.every((r) => r.includes('500')), [JSON.stringify(rows), ...sampleLog].join('\n'))
  await noCanvasError(canvas)
})

await check('DuckDB: EXCEPT와 GROUPING SETS도 DuckDB가 계산', async () => {
  const canvas = page.getByRole('region', { name: '변화' })
  await setSql('SELECT grp FROM sales EXCEPT SELECT grp FROM sales WHERE grp = 0')
  await canvas.getByText(/EXCEPT: 첫째 SELECT에서 둘째 SELECT에도 있는 행을 뺍니다\. 흐린 행이 빠지는 행입니다\. 결과 2행/).waitFor({ timeout: 15000 })
  await setSql('SELECT grp, COUNT(*) FROM sales GROUP BY GROUPING SETS ((grp), ())')
  await canvas.getByText(/GROUPING SETS: 적은 묶음마다 따로 집계를 DB가 전체 데이터로 계산했습니다\. 결과 4행/).waitFor({ timeout: 15000 })
  const total = await canvas.getByRole('table', { name: '그룹 결과' }).locator('tbody tr.tone-total').innerText()
  expect(total.includes('1500'), [total, ...sampleLog].join('\n'))
})

await check('DuckDB: PIVOT 같은 DuckDB 문법도 최종 결과 표로', async () => {
  const canvas = page.getByRole('region', { name: '변화' })
  await finalResult(canvas, 'PIVOT (SELECT grp, amount FROM sales WHERE id <= 6) ON grp USING SUM(amount)', '')
  await finalResult(canvas, 'SELECT grp, list(id ORDER BY id)[1] AS first_id FROM sales GROUP BY grp ORDER BY grp', '1')
  await sqlError(canvas, 'SELECT nope_column FROM sales', /nope_column/i)
})

// ── 3. 실제 오라클 ────────────────────────────────────────────────
await check('틀린 비밀번호 → ORA-01017, 창 유지, 이전 엔진 유지', async () => {
  const dialog = await switchEngine(/^오라클/, async (d) => {
    await d.getByLabel('서비스 이름').fill(SERVICE)
    await d.getByLabel('사용자 이름').fill(USER)
    await d.getByLabel('비밀번호').fill('wrong-password')
  })
  const text = await dialog.getByRole('alert').innerText()
  await shot('04-bad-login')
  expect(text.includes('ORA-01017'), text)
  await dialog.getByRole('button', { name: '취소' }).click()
  expect(await header.getByText('내장 DuckDB · 분석용').isVisible(), 'DuckDB 연결이 유지되지 않음')
})

await check('DuckDB: 테이블 프로필 — DuckDB가 전체 데이터로 센 값', async () => {
  await withProfile(async () => {
    await run('CREATE OR REPLACE TABLE pf AS SELECT i AS id, CASE WHEN i % 4 = 0 THEN NULL ELSE i % 3 END AS grp FROM range(1, 100001) t(i)')
    await tools.getByRole('button', { name: '커밋' }).click()
    const region = await openProfile('pf')
    const text = (await region.innerText()).replace(/\s+/g, ' ')
    expect(text.includes('100,000행 · 컬럼 2개') && text.includes('키 후보: id'), text)
    const id = await profileCells(region, 'id')
    expect(id[1] === '0 (0%)' && id[2] === '100,000' && id[3] === '1' && id[4] === '100000' && id[5] === '50000.5', id.join('|'))
    // 4의 배수 25,000행이 NULL, 나머지 75,000행은 0·1·2
    const grp = await profileCells(region, 'grp')
    expect(grp[1] === '25,000 (25%)' && grp[2] === '3' && grp[3] === '0' && grp[4] === '2', grp.join('|'))
    const lines = await profileValueLines(region, 'grp')
    expect(lines.length === 4 && lines[3] === 'NULL 25,000행 (25%)', lines.join(' | '))
    await closeProfile()
    await run("CREATE OR REPLACE TABLE pt AS SELECT * FROM (VALUES ('Seoul'), ('SEOUL'), (' Busan'), ('Busan '), ('Daegu')) v(name)")
    await tools.getByRole('button', { name: '커밋' }).click()
    const found = await profileTextChecks('pt', 'name')
    expect(found === TEXT_CHECKS, found)
  })
})

await check('DuckDB: 결과 비교 — 화면에 보이는 1,000행이 아니라 10만 행 전체를 DuckDB가 비교', async () => {
  const text = await compareQueries('SELECT grp FROM pf', 'SELECT grp FROM pf WHERE id > 10')
  expect(/기준\(쿼리 \d+\) 100,000행 · 비교\(쿼리 \d+\) 99,990행 · 같은 행 99,990행/.test(text) && text.includes('기준에만 10행'), text)
})

await check('올바른 계정으로 오라클 연결', async () => {
  await switchEngine(/^오라클/, async (d) => {
    await d.getByLabel('서비스 이름').fill(SERVICE)
    await d.getByLabel('사용자 이름').fill(USER)
    await d.getByLabel('비밀번호').fill(PASSWORD)
  })
  await header.getByText(`${USER}@localhost:1521/${SERVICE}`).waitFor({ timeout: 15000 })
  expect(await header.getByText('오라클', { exact: true }).isVisible(), '엔진 이름')
})

await check('끝에 세미콜론이 있어도 실행', async () => {
  const text = await run('SELECT 1 AS one FROM dual;')
  expect(text.includes('1행'), text)
})

await check('CREATE TABLE → 실행되었습니다', async () => {
  let text = await run(
    'CREATE TABLE customers (customer_id VARCHAR2(10) PRIMARY KEY, name VARCHAR2(50), city VARCHAR2(50))',
  )
  expect(text.includes('실행되었습니다'), text)
  text = await run(
    'CREATE TABLE orders (order_id NUMBER PRIMARY KEY, customer_id VARCHAR2(10), amount NUMBER(10,2), ordered_at DATE)',
  )
  expect(text.includes('실행되었습니다'), text)
})

await check('INSERT ALL → 7행이 변경되었습니다', async () => {
  const text = await run(`INSERT ALL
  INTO customers VALUES ('C01', '김하늘', '서울')
  INTO customers VALUES ('C02', '이도윤', '부산')
  INTO customers VALUES ('C03', '박서연', NULL)
  INTO orders VALUES (1001, 'C01', 52000, DATE '2026-11-01')
  INTO orders VALUES (1002, 'C02', 18000.5, DATE '2026-11-02')
  INTO orders VALUES (1003, 'C09', 74000, DATE '2026-11-03')
  INTO orders VALUES (1004, 'C01', 31000, DATE '2026-11-04')
SELECT * FROM dual`)
  expect(text.includes('7행이 변경되었습니다'), text)
})

await check('커밋 버튼', async () => {
  await tools.getByRole('button', { name: '커밋' }).click()
  await page.getByRole('status').getByText('커밋했습니다').waitFor()
})

await check('오라클: 0행이면 자주 나오는 실제 값을 보여 줌', async () => {
  await setSql("SELECT * FROM customers WHERE city = '대구'")
  const box = page.getByRole('region', { name: '왜 0행인가요?' })
  await box.getByText('자주 나오는 값').waitFor({ timeout: 15000 })
  const text = (await box.innerText()).replace(/\s+/g, ' ')
  expect(text.includes("WHERE city = '대구' 0행"), text)
  expect(text.includes("city에 '대구'는 없습니다. 자주 나오는 값:") && text.includes("'서울' 1행") && text.includes('NULL 1행'), text)
})

await check('오라클: 결과 행을 누르면 어느 테이블의 어느 행에서 왔는지 보여 줌', async () => {
  const canvas = page.getByRole('region', { name: '변화' })
  await setSql('SELECT o.order_id, c.name FROM orders o LEFT JOIN customers c ON o.customer_id = c.customer_id ORDER BY o.order_id')
  // 1003번 주문은 고객 C09가 없다 → 짝 없이 NULL로 채워짐
  let panel = await pickResultRow(canvas, 2)
  expect((await cellsOf(panel, 'ORDERS 출처 행'))[0] === '1003', (await cellsOf(panel, 'ORDERS 출처 행')).join('|'))
  expect((await panel.innerText()).includes('짝이 없어 NULL로 채워진 행입니다'), await panel.innerText())
  // 1001번 주문 ↔ 김하늘
  panel = await pickResultRow(canvas, 0)
  expect((await cellsOf(panel, 'CUSTOMERS 출처 행')).join('|').includes('C01|김하늘'), (await cellsOf(panel, 'CUSTOMERS 출처 행')).join('|'))
  await setSql('SELECT customer_id, COUNT(*) AS n FROM orders GROUP BY customer_id ORDER BY customer_id')
  panel = await pickResultRow(canvas, 0)
  expect((await panel.innerText()).includes('이 그룹을 이룬 2줄'), await panel.innerText())
})

await check('오라클: 테이블 프로필 — 빈 문자열은 NULL, CLOB의 거절 이유는 DB 오류 그대로', async () => {
  await withProfile(async () => {
    await run('CREATE TABLE pf (id NUMBER PRIMARY KEY, city VARCHAR2(10), memo CLOB)')
    await run(`INSERT ALL
    INTO pf VALUES (1, '서울', 'a')
    INTO pf VALUES (2, '부산', NULL)
    INTO pf VALUES (3, '서울', 'b')
    INTO pf VALUES (4, '', 'c')
  SELECT * FROM dual`)
    await tools.getByRole('button', { name: '커밋' }).click()
    const region = await openProfile('PF')
    const text = (await region.innerText()).replace(/\s+/g, ' ')
    expect(text.includes('4행 · 컬럼 3개') && text.includes('키 후보: ID') && text.includes("오라클은 빈 문자열('')을 NULL로 셉니다"), text)
    const city = await profileCells(region, 'CITY')
    expect(city[1] === '1 (25%)' && city[2] === '2' && city[3] === '부산' && city[4] === '서울', city.join('|'))
    const memo = await profileCells(region, 'MEMO')
    expect(memo[1] === '1 (25%)' && memo[2] === '', `${memo.join('|')} — 프로필 전체: ${text}`)
    expect(/MEMO: ORA-\d{5}/.test(text), text)
    const lines = await profileValueLines(region, 'CITY')
    expect(lines.join(' | ') === '서울 2행 (50%) | 부산 1행 (25%) | NULL 1행 (25%)', lines.join(' | '))
    await closeProfile()
    await run('DROP TABLE pf PURGE')
    await run('CREATE TABLE pt (name VARCHAR2(10))')
    await run(`INSERT ALL
    INTO pt VALUES ('Seoul')
    INTO pt VALUES ('SEOUL')
    INTO pt VALUES (' Busan')
    INTO pt VALUES ('Busan ')
    INTO pt VALUES ('Daegu')
  SELECT * FROM dual`)
    await tools.getByRole('button', { name: '커밋' }).click()
    const found = await profileTextChecks('PT', 'NAME')
    expect(found === TEXT_CHECKS, found)
    await run('DROP TABLE pt PURGE')
  })
})

await check('오라클: 결과 비교 — WITH·같은 이름 두 컬럼도, 컬럼은 순서로 맞추고 이름이 다르면 알림', async () => {
  const text = await compareQueries(
    'WITH o AS (SELECT customer_id FROM orders) SELECT customer_id, customer_id FROM o ORDER BY 1',
    'SELECT customer_id, customer_id AS c2 FROM orders WHERE order_id <> 1001',
  )
  expect(text.includes('두 결과가 다릅니다') && text.includes('기준에만 1행') && text.includes('비교에만 0행'), text)
  expect(text.includes('C01 C01 2 1'), text)
  expect(text.includes('컬럼 이름이 다릅니다(CUSTOMER_ID → C2)'), text)
  const refused = await compareQueries('SELECT customer_id FROM orders', 'SELECT customer_id, name FROM customers')
  expect(refused.includes('열 개수가 다릅니다(기준 1개, 비교 2개)'), refused)
})

await check('오라클: 자동완성 — 오라클 테이블의 컬럼', async () => {
  await setSql('SELECT c. FROM customers c')
  await page.keyboard.press('Control+Home')
  for (let i = 0; i < 'SELECT c.'.length; i++) await page.keyboard.press('ArrowRight')
  await page.keyboard.press('Control+Space')
  const labels = await completionLabels()
  expect(labels.includes('CUSTOMER_ID') && labels.includes('CITY'), `c. 뒤: ${labels.join(' / ')}`)
  await page.keyboard.press('Escape')
})

await check('LEFT JOIN: 한글, 소수, 날짜, NULL 표시', async () => {
  const text = await run(`SELECT o.order_id, o.customer_id, o.amount, o.ordered_at, c.name, c.city
FROM orders o
LEFT JOIN customers c ON o.customer_id = c.customer_id
ORDER BY o.order_id`)
  await shot('05-oracle-left-join')
  expect(text.includes('4행'), text)
  const r1 = await cellTexts(0)
  expect(r1.join('|') === '1|1001|C01|52000|2026-11-01T00:00:00|김하늘|서울', `1행: ${r1.join('|')}`)
  const r2 = await cellTexts(1)
  expect(r2[3] === '18000.5', `소수: ${r2[3]}`)
  const r3 = await cellTexts(2)
  expect(r3[5] === 'NULL' && r3[6] === 'NULL', `1003 행: ${r3.join('|')}`)
  const nullCells = await resultPanel.locator('td.null').count()
  expect(nullCells === 2, `NULL 칸 수 ${nullCells}`)
})

await check('오라클: JOIN 뒤 WHERE도 DB가 판정', async () => {
  const canvas = page.getByRole('region', { name: '변화' })
  await setSql('SELECT * FROM orders o LEFT JOIN customers c ON o.customer_id = c.customer_id WHERE c.city IS NOT NULL')
  const done = canvas.getByText(/대표 행 .*(빠졌습니다|모두 조건에 맞습니다|조건에 맞는 행이 없습니다)/)
  await done.waitFor({ timeout: 15000 }).catch(() => {})
  const status = await canvas.locator('.live-status').innerText()
  expect(/대표 행/.test(status) && !status.includes('확인할 수 없습니다'), [status, ...sampleLog].join('\n'))
})

await check('오라클: 조인 + GROUP BY + ORDER BY 2 — 그룹 결과는 전체 데이터, 순서는 DB', async () => {
  const canvas = page.getByRole('region', { name: '변화' })
  await setSql('SELECT c.city, COUNT(*), SUM(o.amount) FROM orders o LEFT JOIN customers c ON o.customer_id = c.customer_id GROUP BY c.city ORDER BY 2 DESC, 1')
  await canvas.getByText(/GROUP BY: 전체 \d+개 그룹 중 \d+개를 보여 줍니다/).waitFor({ timeout: 15000 })
  await page.waitForTimeout(600)
  const rows = await canvas.getByRole('table', { name: '그룹 결과' }).locator('tbody tr').allInnerTexts()
  // 서울(C01) 주문이 2건으로 가장 많다.
  expect(rows.length >= 2 && rows[0].includes('서울') && rows[0].includes('2행 → 1행'), [JSON.stringify(rows), ...sampleLog].join('\n'))
  const combined = await canvas.getByRole('table', { name: '합쳐진 테이블 LEFT JOIN 결과' }).locator('tbody tr.grp-0').count()
  expect(combined === 2, `서울 그룹 대표 행 ${combined}개`)
  await shot('05d-oracle-group')
})

await check('오라클: UPDATE 미리보기 — 오라클 함수로 새 값을 계산, 데이터는 그대로', async () => {
  const canvas = page.getByRole('region', { name: '변화' })
  await setSql("UPDATE orders o SET amount = ROUND(o.amount * 1.1) WHERE o.customer_id = 'C01'")
  await canvas.getByText('2행이 바뀝니다. 실행 버튼을 눌러야 실제로 반영됩니다').waitFor({ timeout: 15000 })
  const changed = await canvas.locator('table[aria-label$="바뀔 행"] td.changed').allInnerTexts()
  expect(changed.some((c) => c === '52000 → 57200') && changed.some((c) => c === '31000 → 34100'), JSON.stringify(changed))
  await shot('05e-oracle-preview-update')
  await run("SELECT amount FROM orders WHERE order_id = 1001")
  expect((await cellTexts(0))[1] === '52000', '미리보기가 데이터를 바꿈')
})

await check('오라클: ORDER BY 순서도 DB가 정함(NULL은 오라클 기본대로 뒤)', async () => {
  const canvas = page.getByRole('region', { name: '변화' })
  await setSql('SELECT * FROM orders o LEFT JOIN customers c ON o.customer_id = c.customer_id ORDER BY c.city')
  await canvas.getByText(/대표 행을 ORDER BY c\.city 순서로 놓았습니다/).waitFor({ timeout: 15000 })
  await page.waitForTimeout(700)
  const rows = await canvas.getByRole('table', { name: '합쳐진 테이블 LEFT JOIN 결과' }).locator('tbody tr').allInnerTexts()
  // 오라클은 오름차순에서 NULL이 맨 뒤: 짝 없는 주문(C09, 도시 NULL)이 끝에 온다.
  const last = rows[rows.length - 1] ?? ''
  expect(rows.length > 1 && last.includes('NULL') && !rows[0].includes('NULL'), [JSON.stringify(rows), ...sampleLog].join('\n'))
})

await check('오라클: NVL 계산 컬럼, DISTINCT, FETCH FIRST, ROWNUM을 오라클이 판정', async () => {
  const canvas = page.getByRole('region', { name: '변화' })
  await setSql("SELECT o.order_id, NVL(c.city, '미정') AS city2 FROM orders o LEFT JOIN customers c ON o.customer_id = c.customer_id")
  await canvas.getByText('SELECT: 새로 계산한 컬럼 1개(city2)는 DB가 대표 행마다 계산한 값입니다').waitFor({ timeout: 15000 })
  const computed = await canvas.getByRole('table', { name: 'SELECT 결과' }).innerText()
  expect(computed.includes('미정') && computed.includes('서울'), [computed, ...sampleLog].join('\n'))

  await setSql('SELECT DISTINCT customer_id FROM orders')
  await canvas.getByText('DISTINCT: 같은 값의 행이 한 행으로 합쳐집니다. 중복을 뺀 결과는 전체 3행입니다').waitFor({ timeout: 15000 })

  await setSql('SELECT o.order_id, o.amount * 2 AS twice FROM orders o ORDER BY o.amount DESC FETCH FIRST 2 ROWS ONLY')
  await canvas.getByText('FETCH: 전체 4행 중 앞의 2행만 남고 나머지는 잘립니다').waitFor({ timeout: 15000 })
  const rows = await canvas.getByRole('table', { name: '행 개수 제한 결과' }).locator('tbody tr').allInnerTexts()
  expect(rows.length === 4 && rows[0].includes('1003') && rows[0].includes('148000'), [JSON.stringify(rows), ...sampleLog].join('\n'))
  await shot('05f-oracle-fetch')

  await setSql('SELECT order_id FROM orders WHERE ROWNUM <= 2 ORDER BY amount DESC')
  await canvas.getByText('ROWNUM: WHERE를 통과한 행에 읽은 순서대로 번호를 붙여 2행만 남깁니다').waitFor({ timeout: 15000 })
  const sorted = await canvas.getByRole('table', { name: 'ROWNUM 뒤 ORDER BY 결과' }).locator('tbody tr').count()
  expect(sorted === 2, `정렬 결과 ${sorted}행`)
})

await check('오라클: NATURAL JOIN·세 테이블 조인·IN 서브쿼리·인라인 뷰를 오라클이 판정', async () => {
  const canvas = page.getByRole('region', { name: '변화' })
  await setSql('SELECT * FROM orders NATURAL JOIN customers')
  await canvas.getByText(/NATURAL JOIN: 이름이 같은 컬럼\(CUSTOMER_ID\)끼리/).waitFor({ timeout: 15000 })
  await canvas.getByRole('table', { name: '합쳐진 테이블 NATURAL INNER JOIN 결과' }).locator('tbody tr').first().waitFor({ timeout: 15000 })
  await noCanvasError(canvas)

  await setSql('SELECT * FROM orders o JOIN customers c ON o.customer_id = c.customer_id LEFT JOIN orders p ON p.customer_id = c.customer_id AND p.order_id <> o.order_id')
  await canvas.getByText('앞에서 이은 결과(ORDERS ⋈ CUSTOMERS)에 ORDERS을(를) LEFT JOIN으로 잇습니다').waitFor({ timeout: 15000 })
  await page.waitForTimeout(600)
  const chain = await canvas.getByRole('table', { name: '합쳐진 테이블 LEFT JOIN 결과' }).locator('tbody tr').allInnerTexts()
  // 서울(C01) 주문 두 건은 서로 짝, 부산(C02) 주문은 짝 없이 NULL
  expect(chain.length >= 3 && chain.some((r) => r.includes('부산') && r.includes('NULL')), [JSON.stringify(chain), ...sampleLog].join('\n'))
  await noCanvasError(canvas)
  await shot('05g-oracle-three-tables')

  await setSql("SELECT * FROM orders o WHERE o.customer_id IN (SELECT customer_id FROM customers WHERE city = '서울')")
  await canvas.getByText('IN (서브쿼리): DB가 서브쿼리를 먼저 실행한 결과 1행 중 하나와 같은 값을 가진 행만 남습니다').waitFor({ timeout: 15000 })
  await canvas.getByText('대표 행 4개 중 2개가 조건에 맞지 않아 빠졌습니다').waitFor({ timeout: 15000 })

  await setSql('SELECT v.customer_id, v.total FROM (SELECT customer_id, SUM(amount) AS total FROM orders GROUP BY customer_id) v ORDER BY v.total DESC')
  await canvas.getByText('인라인 뷰: FROM 속 서브쿼리를 DB가 먼저 실행한 결과(전체 3행)를 테이블처럼 씁니다').waitFor({ timeout: 15000 })
  await canvas.getByText(/대표 행을 ORDER BY v\.total DESC 순서로 놓았습니다/).waitFor({ timeout: 15000 })
  await page.waitForTimeout(600)
  const view = await canvas.getByRole('table', { name: '인라인 뷰 대표 행' }).locator('tbody tr').allInnerTexts()
  expect(view.length === 3 && view[0].includes('C01') && view[0].includes('83000'), [JSON.stringify(view), ...sampleLog].join('\n'))
  await noCanvasError(canvas)
  await shot('05h-oracle-inline-view')
})

await check('오라클: WITH·RANK OVER·UNION ALL·CUBE를 오라클이 계산', async () => {
  const canvas = page.getByRole('region', { name: '변화' })
  await setSql('WITH t AS (SELECT customer_id, SUM(amount) AS total FROM orders GROUP BY customer_id) SELECT t.customer_id, RANK() OVER (ORDER BY t.total DESC) AS rk FROM t')
  await canvas.getByText('WITH t: WITH에 정의한 쿼리를 DB가 먼저 실행한 결과(전체 3행)를 테이블처럼 씁니다').waitFor({ timeout: 15000 })
  await canvas.getByText(/RANK … OVER: 전체 행을 하나의 파티션으로 t\.total DESC 순서로 순위를 매깁니다/).waitFor({ timeout: 15000 })
  await page.waitForTimeout(600)
  const rank = await canvas.getByRole('table', { name: '분석 함수 결과' }).locator('tbody tr').allInnerTexts()
  expect(rank.length === 3 && rank[0].includes('C01') && rank[0].trim().endsWith('1'), [JSON.stringify(rank), ...sampleLog].join('\n'))
  await noCanvasError(canvas)
  await shot('05i-oracle-with-window')

  await setSql('SELECT customer_id FROM orders UNION ALL SELECT customer_id FROM customers')
  const line = canvas.getByText(/UNION ALL: 두 SELECT의 행을 그대로 이어 붙입니다\. 결과 \d+행 = 4 \+ \d+/)
  await line.waitFor({ timeout: 15000 })
  const m = /결과 (\d+)행 = 4 \+ (\d+)/.exec(await line.innerText())
  expect(m && Number(m[1]) === 4 + Number(m[2]), await line.innerText())

  await setSql('SELECT c.city, COUNT(*) FROM orders o JOIN customers c ON o.customer_id = c.customer_id GROUP BY CUBE(c.city)')
  await canvas.getByText(/CUBE: 기준의 모든 조합마다 소계를 DB가 전체 데이터로 계산했습니다/).waitFor({ timeout: 15000 })
  const total = await canvas.getByRole('table', { name: '그룹 결과' }).locator('tbody tr.tone-total').innerText()
  expect(total.includes('총계') && total.includes('3'), [total, ...sampleLog].join('\n'))
  await shot('05j-oracle-cube')
})

await check('오라클: CONNECT BY·(+) 조인·PERCENT도 최종 결과 표로, 틀린 쿼리는 ORA 오류', async () => {
  const canvas = page.getByRole('region', { name: '변화' })
  await finalResult(canvas, 'SELECT LEVEL AS lv FROM dual CONNECT BY LEVEL <= 3', '3')
  const hier = canvas.getByRole('table', { name: '계층 결과' })
  await expectPoll(async () => (await hier.locator('tbody tr').count().catch(() => 0)) === 3, '계층 결과 3행')
  await canvas.getByText(/계층 쿼리: START WITH가 없어 모든 행\(1행\)이 1단계에서 시작합니다.*가장 깊은 단계 3/).waitFor({ timeout: 15000 })
  await finalResult(canvas, 'SELECT o.order_id, c.name FROM orders o, customers c WHERE o.customer_id = c.customer_id(+) ORDER BY o.order_id', '')
  await canvas.getByRole('table', { name: '합쳐진 테이블 LEFT JOIN (+) 결과' }).waitFor({ timeout: 15000 })
  await setSql("INSERT ALL INTO customers (customer_id, name) VALUES (id, nm) INTO customers (customer_id) VALUES (id2) SELECT 'Z1' id, 'z' nm, 'Z2' id2 FROM dual")
  await canvas.getByText(/INSERT ALL: SELECT 결과 1행을 모든 INTO에 한 번씩 넣습니다 — CUSTOMERS 1행, CUSTOMERS 1행/).waitFor({ timeout: 15000 })
  await setSql('UPDATE orders SET amount = amount + 1')
  await canvas.getByRole('button', { name: '되돌리며 미리보기' }).click()
  await canvas.getByText(/실제로 실행해 본 결과\(모두 되돌렸습니다\): ORDERS (\d+)행 → \1행, (\d+)행이 늘고 \2행이 줄었습니다/).waitFor({ timeout: 20000 })
  await setSql('ALTER TABLE orders ADD CONSTRAINT ck_amount CHECK (amount > 1000000)')
  await canvas.getByText(/CHECK \(amount > 1000000\): \d+행 중 \d+행이 어겨 DB가 제약을 추가하지 않습니다/).waitFor({ timeout: 15000 })
  await finalResult(canvas, 'SELECT order_id FROM orders ORDER BY order_id FETCH FIRST 50 PERCENT ROWS ONLY', '')
  await sqlError(canvas, 'SELECT nope_column FROM orders', /ORA-00904/)
})

await check('PL/SQL: 치환 변수(&이름) — 실행할 때 값을 묻고 바꿔 오라클에 보냄(같은 이름 두 번이면 두 번)', async () => {
  // 사용자가 보낸 블록 그대로: 전에는 & 그대로 보내 PLS-00103
  await setSql('DECLARE\n  v_num1 NUMBER := &숫자입력;\n  v_num2 NUMBER := &숫자입력;\n  v_sum NUMBER;\nBEGIN\n  v_sum := v_num1 + v_num2;\n  DBMS_OUTPUT.PUT_LINE(v_sum);\nEND;')
  const canvas = page.getByRole('region', { name: '변화' })
  await canvas.getByText(/치환 변수\(&숫자입력\)는 실행할 때 값을 묻습니다/).waitFor({ timeout: 15000 })
  const response = waitQuery()
  await tools.getByRole('button', { name: '실행', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '치환 변수 입력' })
  await dialog.waitFor({ timeout: 10000 })
  await dialog.getByRole('textbox', { name: '숫자입력 (1번째)' }).fill('3')
  await dialog.getByRole('textbox', { name: '숫자입력 (2번째)' }).fill('5')
  await dialog.getByRole('button', { name: '실행' }).click()
  await response
  const out = await resultPanel.getByRole('region', { name: 'DBMS_OUTPUT 출력' }).locator('pre').innerText()
  expect(out === '8', JSON.stringify(out))
  // DEFINE 값은 묻지 않고, SET DEFINE OFF 뒤의 &는 글자 그대로
  const script = waitQuery()
  await setSql("DEFINE 이름 = '오라클'\nSELECT '&이름' AS v FROM dual;\nSET DEFINE OFF\nSELECT 'A&B' AS w FROM dual;\nSET DEFINE ON")
  await tools.getByRole('button', { name: '스크립트 실행' }).click()
  await script
  await page.waitForTimeout(1500)
  expect(!(await dialog.isVisible()), '정의된 값인데 값을 물음')
  const text = (await resultPanel.innerText()).replace(/\s+/g, ' ')
  expect(text.includes('오라클') && text.includes('A&B'), text)
})

await check('PL/SQL: VARIABLE·바인드 변수 — 블록이 넣은 값을 PRINT, REFCURSOR는 표로, 선언하지 않은 :이름은 묻기', async () => {
  const response = waitQuery()
  await setSql('VARIABLE total NUMBER\nBEGIN\n  :total := 3 + 5;\nEND;\n/\nPRINT total')
  await tools.getByRole('button', { name: '스크립트 실행' }).click()
  await response
  await resultPanel.getByRole('columnheader', { name: 'TOTAL' }).waitFor({ timeout: 15000 })
  let text = (await resultPanel.innerText()).replace(/\s+/g, ' ')
  expect(/TOTAL 1 8/.test(text), text)
  const cursor = waitQuery()
  await setSql('VARIABLE c REFCURSOR\nBEGIN\n  OPEN :c FOR SELECT level AS n FROM dual CONNECT BY level <= 3;\nEND;\n/\nPRINT c')
  await tools.getByRole('button', { name: '스크립트 실행' }).click()
  await cursor
  await resultPanel.getByRole('columnheader', { name: 'N' }).waitFor({ timeout: 15000 })
  const cells = await resultPanel.locator('tbody td:not(.rownum)').allInnerTexts()
  expect(cells.map((c) => c.trim()).join(',') === '1,2,3', cells.join(','))
  text = await runAsking('SELECT order_id FROM orders WHERE customer_id = :cid ORDER BY order_id', '바인드 변수 입력', ['C01'])
  expect(/2행/.test(text), text)
  // 바인드가 있는 블록의 컴파일 오류도 입력창 줄 번호 그대로
  text = await run('BEGIN\n  :total := 1;\n  no_such_thing;\nEND;')
  expect(/(line|줄) 3/.test(text), text)
})

await check('PL/SQL: ACCEPT — 안내 글로 값을 묻고(NUMBER는 숫자만) 치환 변수로 씀', async () => {
  await setSql("ACCEPT n NUMBER PROMPT '숫자를 입력하세요: '\nSELECT &n * 2 AS v FROM dual;")
  const dialog = page.getByRole('dialog', { name: 'ACCEPT 입력' })
  try {
    const response = waitQuery()
    await tools.getByRole('button', { name: '스크립트 실행' }).click()
    await dialog.waitFor({ timeout: 10000 })
    // 화면 글을 읽으면 끝의 공백은 빠진다
    expect((await dialog.innerText()).includes('숫자를 입력하세요:'), await dialog.innerText())
    await dialog.locator('input').fill('abc')
    await dialog.getByRole('button', { name: '실행' }).click()
    await dialog.getByRole('alert').waitFor({ timeout: 5000 })
    await dialog.locator('input').fill('21')
    await dialog.getByRole('button', { name: '실행' }).click()
    await response
    await resultPanel.getByRole('columnheader', { name: 'V' }).waitFor({ timeout: 15000 })
    const v = (await resultPanel.locator('tbody td:not(.rownum)').first().innerText()).trim()
    expect(v === '42', v)
  } finally {
    // 실패해 창이 열린 채 남으면 뒤 검사가 실행 버튼을 누르지 못한다
    if (await dialog.isVisible()) await page.keyboard.press('Escape')
  }
})

await check('PL/SQL: 익명 블록의 DBMS_OUTPUT 출력이 결과 아래에 보임', async () => {
  const text = await run("BEGIN\n  FOR i IN 1..3 LOOP\n    DBMS_OUTPUT.PUT_LINE('줄 ' || i);\n  END LOOP;\nEND;")
  const out = await resultPanel.getByRole('region', { name: 'DBMS_OUTPUT 출력' }).locator('pre').innerText()
  expect(out === '줄 1\n줄 2\n줄 3', `${JSON.stringify(out)}\n${text}`)
  await shot('05a-plsql-output')
})

await check('PL/SQL: 오류 전까지의 출력도 오류와 함께 보임', async () => {
  const text = await run("DECLARE\n  n NUMBER := 0;\nBEGIN\n  DBMS_OUTPUT.PUT_LINE('나누기 전');\n  n := 1 / n;\nEND;")
  expect(text.includes('ORA-01476') && text.includes('나누기 전'), text)
})

await check('PL/SQL: 프로시저 컴파일 오류를 입력창 줄 번호로, 누르면 그 줄로 이동', async () => {
  const text = await run('CREATE OR REPLACE PROCEDURE bad_proc IS\nBEGIN\n  no_such_thing;\nEND;')
  expect(text.includes('컴파일 오류'), text)
  const item = resultPanel.locator('.compile-errors button').filter({ hasText: 'PLS-00201' }).first()
  const label = await item.innerText()
  expect(/3줄/.test(label), label)
  await item.click()
  const active = await page.locator('.cm-activeLine').first().innerText()
  expect(active.includes('no_such_thing'), active)
  await shot('05b-plsql-compile-error')
  await run('DROP PROCEDURE bad_proc')
})

await check('PL/SQL: 스크립트 실행(F5)으로 SET·프로시저·/·EXEC·SELECT를 차례로', async () => {
  await setSql(
    [
      'SET SERVEROUTPUT ON',
      'CREATE OR REPLACE PROCEDURE add_order(p_id NUMBER) IS',
      'BEGIN',
      "  INSERT INTO orders VALUES (p_id, 'C01', 100, SYSDATE);",
      "  DBMS_OUTPUT.PUT_LINE('추가: ' || p_id);",
      'END;',
      '/',
      'EXEC add_order(2001)',
      'SELECT order_id FROM orders WHERE order_id = 2001;',
      'ROLLBACK;',
      'DROP PROCEDURE add_order;',
    ].join('\n'),
  )
  await page.keyboard.press('F5')
  // 스크립트 끝의 DROP PROCEDURE 때문에 실행 전에 한 번 묻는다.
  const confirm = page.getByRole('alertdialog', { name: '실행 확인' })
  await confirm.waitFor({ timeout: 5000 })
  const asked = await confirm.innerText()
  expect(asked.includes('DROP PROCEDURE add_order'), asked)
  await confirm.getByRole('button', { name: '그래도 실행' }).click()
  const summary = resultPanel.getByText(/6개 문장을 모두 실행했습니다|오류로 멈췄습니다/)
  await summary.waitFor({ timeout: 20000 })
  const text = (await resultPanel.innerText()).trim()
  const steps = await resultPanel.getByRole('list', { name: '스크립트 실행 기록' }).getByRole('listitem').count()
  const out = await resultPanel.getByRole('region', { name: 'DBMS_OUTPUT 출력' }).locator('pre').innerText()
  expect(text.includes('6개 문장을 모두 실행했습니다') && steps === 6 && out === '추가: 2001' && text.includes('2001'), text)
  await shot('05c-plsql-script')
  const after = await run('SELECT COUNT(*) AS N FROM orders WHERE order_id = 2001')
  expect((await cellTexts(0))[1] === '0', after)
})

await check('Ctrl+Enter는 커서가 있는 문장만 실행', async () => {
  await setSql('SELECT 1 AS one_a FROM dual;\nSELECT 2 AS two_b FROM dual;')
  const response = waitQuery()
  await page.keyboard.press('Control+Enter')
  await response
  await page.waitForTimeout(150)
  const text = (await resultPanel.innerText()).trim()
  expect(text.includes('TWO_B') && !text.includes('ONE_A'), text)
})

await check('고객 테이블의 NULL city', async () => {
  await run("SELECT * FROM customers WHERE customer_id = 'C03'")
  const r = await cellTexts(0)
  expect(r[3] === 'NULL', `C03: ${r.join('|')}`)
})

await check('없는 테이블 → ORA-00942', async () => {
  await run('SELECT * FROM no_such_table')
  const text = await resultPanel.getByRole('alert').innerText()
  await shot('06-error')
  expect(text.includes('ORA-00942'), text)
})

await check('롤백 버튼이 커밋 안 된 변경을 취소', async () => {
  let text = await run("INSERT INTO customers VALUES ('C04', '최유진', '광주')")
  expect(text.includes('1행이 변경되었습니다'), text)
  await tools.getByRole('button', { name: '롤백' }).click()
  await page.getByRole('status').getByText('롤백했습니다').waitFor()
  text = await run('SELECT COUNT(*) AS cnt FROM customers')
  const r = await cellTexts(0)
  expect(r[1] === '3', `롤백 후 고객 수 ${r[1]}`)
})

await check('선택한 부분만 Ctrl+Enter로 실행', async () => {
  await setSql("SELECT 'A' AS x FROM dual\nSELECT 'B' AS x FROM dual")
  await page.keyboard.press('Control+End')
  await page.keyboard.press('Shift+Home')
  const response = waitQuery()
  await page.keyboard.press('Control+Enter')
  await response
  await page.waitForTimeout(150)
  const r = await cellTexts(0)
  expect(r[1] === 'B', `결과 ${r.join('|')}`)
})

await check('1,500행 → 한 페이지 1,000행, 가운데 아래에서 2페이지로 넘김', async () => {
  await run('SELECT LEVEL AS n FROM dual CONNECT BY LEVEL <= 1500')
  await shot('07-pages')
  await checkPages(1500, '1001')
})

await check('25만 행 결과를 10·100페이지씩, 맨 끝·맨 처음으로 넘김', async () => {
  await run('SELECT LEVEL AS n FROM dual CONNECT BY LEVEL <= 250000')
  await shot('07b-page-jumps')
  await checkJumps(250000)
})

await check('오라클: 실제 실행 계획 — 권한이 없으면 필요한 권한을, 권한을 주면 SQL 트레이스를 TKPROF 형식으로', async () => {
  const sql = "SELECT * FROM orders o JOIN customers c ON o.customer_id = c.customer_id WHERE c.customer_id = 'C01'"
  await setSql(sql)
  await tools.getByRole('button', { name: '실행 계획' }).click()
  const panel = page.getByRole('region', { name: '결과', exact: true })
  await panel.getByText(/GRANT ALTER SESSION, SELECT_CATALOG_ROLE TO PLANNER/i).waitFor({ timeout: 30000 })
  // 관리자 계정으로 권한을 주고, 다시 앱 계정으로 연결한다
  await switchEngine(/^오라클/, async (d) => {
    await d.getByLabel('서비스 이름').fill(SERVICE)
    await d.getByLabel('사용자 이름').fill('system')
    await d.getByLabel('비밀번호').fill(ADMIN_PASSWORD)
  })
  await header.getByText(/system@localhost/i).waitFor({ timeout: 15000 })
  const granted = await run(`GRANT ALTER SESSION, SELECT_CATALOG_ROLE TO ${USER}`)
  expect(!granted.includes('ORA-'), granted)
  await switchEngine(/^오라클/, async (d) => {
    await d.getByLabel('서비스 이름').fill(SERVICE)
    await d.getByLabel('사용자 이름').fill(USER)
    await d.getByLabel('비밀번호').fill(PASSWORD)
  })
  await header.getByText(`${USER}@localhost:1521/${SERVICE}`).waitFor({ timeout: 15000 })
  await setSql(sql)
  const { summary, text } = await planOf()
  expect(summary.includes('TKPROF'), summary)
  // TKPROF와 같은 칸: 호출 표, 라이브러리 캐시·옵티마이저·사용자, Row Source Operation, 기다림
  console.log('---- 오라클 실제 실행 계획(TKPROF 형식) 원문 ----\n' + text + '\n---- 끝 ----')
  expect(/^\*+\n\nSQL ID: \w+ Plan Hash: \d+\n\n\/\* SQLP_PLAN_\w+ \*\/ SELECT [^\n]+\n\ncall /.test(text), 'SQL ID 줄 모양이 다름(원문은 로그 위쪽)')
  for (const t of ['call     count       cpu    elapsed       disk      query    current        rows', 'Parse ', 'Execute ', 'Fetch ', 'total ',
    'Misses in library cache during parse:', 'Optimizer mode: ALL_ROWS', 'Parsing user id:', 'Number of plan statistics captured: 1', 'Rows (1st) Rows (avg) Rows (max)  Row Source Operation',
    'Elapsed times include waiting on following events:']) expect(text.includes(t), `${t} 없음(원문은 로그 위쪽)`)
  expect(/\n {8,}\d+ +\d+ +\d+  [A-Z]/.test(text), 'Rows (1st)/(avg)/(max) 줄이 없음(원문은 로그 위쪽)')
  expect(text.includes('(cr=') && text.includes(' starts='), 'Row Source Operation에 (cr=…starts=…)가 없음(원문은 로그 위쪽)')
  // Fetch 줄의 행 수 = 실제 결과 행 수
  await run(sql.replace('SELECT *', 'SELECT COUNT(*) AS n')) // SELECT *를 감싸면 같은 이름 열(customer_id) 때문에 ORA-00918
  const counted = (await cellTexts(0))[1]
  const fetched = text.split('\n').find((l) => l.startsWith('Fetch '))
  expect(fetched.trim().split(/\s+/).at(-1) === counted, `${fetched} / 결과 ${counted}행`)
  // DML은 실행 후 되돌린다
  await run('SELECT COUNT(*) AS n FROM orders')
  const before = (await cellTexts(0))[1]
  await setSql('DELETE FROM orders')
  const del = await planOf()
  expect(del.summary.includes('실행한 뒤 되돌렸습니다') && /\n[ \d]+  DELETE /.test(del.text), del.summary + '\n' + del.text)
  await run('SELECT COUNT(*) AS n FROM orders')
  expect((await cellTexts(0))[1] === before, `되돌린 뒤 행 수 ${before} → ${(await cellTexts(0))[1]}`)
})

await check('연결 해제 후 Ctrl+Enter → 연결 안내', async () => {
  await header.getByRole('button', { name: '연결 해제' }).click()
  await header.getByText('연결 안 됨').waitFor()
  await setSql('SELECT 1 FROM dual')
  await page.keyboard.press('Control+Enter')
  const text = await resultPanel.getByRole('alert').innerText()
  expect(text.includes('먼저 데이터베이스에 연결하세요'), text)
})

await check('다시 내장 H2에 연결하면 커밋한 테이블이 남아 있음', async () => {
  await header.getByRole('button', { name: '연결', exact: true }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('radio', { name: /내장 H2/ }).check()
  await dialog.getByRole('button', { name: '연결', exact: true }).click()
  await header.getByText('내장 H2 · 오라클식').waitFor({ timeout: 15000 })
  await run('SELECT COUNT(*) AS cnt FROM h2_orders')
  const r = await cellTexts(0)
  expect(r[1] === '3', `h2_orders ${r[1]}`)
})

await check('브라우저 콘솔 오류 없음', async () => {
  const real = consoleErrors.filter((e) => !e.includes('status of 400'))
  expect(real.length === 0, real.join(' / '))
})

await browser.close()
console.log(results.join('\n'))
console.log(`\n${results.length - failed} passed, ${failed} failed`)
process.exit(failed ? 1 : 0)
