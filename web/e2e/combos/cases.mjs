// SQL 조합 자동 테스트의 문장 목록.
// 어떤 문장이 맞는지는 DB가 정한다. 여기서는 "써 볼 만한 모든 조합"을 만든다.
//   (A) 절 조합: WHERE·GROUP BY·HAVING·DISTINCT·ORDER BY·행 제한·분석 함수를 켜고 끄는 모든 경우 × FROM 모양 여러 개
//   (B) 짝 조합(all-pairs): FROM 모양·WHERE 형태·SELECT 형태·ORDER BY 형태·행 제한 형태에서 어떤 두 형태를 골라도 한 번은 같이 나온다
//   (C) 따로 모은 것: 집합 연산, 서브쿼리 자리, 계층 쿼리, PIVOT, 재귀 WITH, DML, 틀린 SQL, 쓰기 습관(주석·대소문자·세미콜론 등)
// 각 문장: { id, sql, kind: 'select' | 'dml', exact: 행까지 비교해도 되는지(행 제한이 순서에 따라 달라지지 않는지),
//   ordered: ORDER BY가 행 순서를 하나로 정하는지(출력 열 전부나 겹치지 않는 키로 정렬) — 그러면 행 순서까지 비교한다 }

/** 엔진마다 즐겨 쓰는 문법(다른 쪽 문법도 (C)에서 따로 써 본다. 맞는지는 DB가 정한다) */
export const DIALECT = {
  h2: { limit: (n, off) => (off ? `OFFSET ${off} ROWS FETCH NEXT ${n} ROWS ONLY` : `FETCH FIRST ${n} ROWS ONLY`), minus: 'MINUS', dual: ' FROM dual' },
  oracle: { limit: (n, off) => (off ? `OFFSET ${off} ROWS FETCH NEXT ${n} ROWS ONLY` : `FETCH FIRST ${n} ROWS ONLY`), minus: 'MINUS', dual: ' FROM dual' },
  duckdb: { limit: (n, off) => (off ? `LIMIT ${n} OFFSET ${off}` : `LIMIT ${n}`), minus: 'EXCEPT', dual: '' },
}

// ── FROM 모양 ────────────────────────────────────────────────────
// 각 모양에서 절이 쓸 식: num(숫자), text(글자), grp(묶을 값), dept(부서 번호), date(날짜),
// keys(순서를 하나로 정하는 열들), corr(상관 서브쿼리 조건), join(쉼표 조인처럼 WHERE에 꼭 넣을 조건)
const emp = (a) => ({ num: `${a}salary`, text: `${a}name`, grp: `${a}dept_id`, dept: `${a}dept_id`, date: `${a}hired`, keys: [`${a}emp_id`], corr: `s.emp_id = ${a}emp_id` })
const SOURCES = {
  table: { from: 'CB_EMP', ...emp('') },
  alias: { from: 'CB_EMP e', ...emp('e.') },
  quoted: { from: '"CB_EMP" e', ...emp('e.') },
  lower: { from: 'cb_emp e', ...emp('e.') },
  view: { from: '(SELECT emp_id, name, dept_id, salary, hired FROM CB_EMP WHERE emp_id < 112) e', ...emp('e.') },
  view2: { from: '(SELECT * FROM (SELECT emp_id, name, dept_id, salary, hired FROM CB_EMP) x WHERE x.salary IS NOT NULL) e', ...emp('e.') },
  cte: { with: 'WITH v AS (SELECT emp_id, name, dept_id, salary, hired FROM CB_EMP)', from: 'v e', ...emp('e.') },
  cte2: {
    with: 'WITH v AS (SELECT emp_id, name, dept_id, salary, hired FROM CB_EMP), w AS (SELECT * FROM v WHERE dept_id IS NOT NULL)',
    from: 'w e',
    ...emp('e.'),
  },
  inner: { from: 'CB_EMP e JOIN CB_DEPT d ON e.dept_id = d.dept_id', ...emp('e.'), grp: 'd.dept_name', keys: ['e.emp_id'] },
  innerKw: { from: 'CB_EMP e INNER JOIN CB_DEPT d ON e.dept_id = d.dept_id AND d.loc IS NOT NULL', ...emp('e.'), grp: 'd.loc', keys: ['e.emp_id'] },
  left: { from: 'CB_EMP e LEFT JOIN CB_DEPT d ON e.dept_id = d.dept_id', ...emp('e.'), grp: 'd.dept_name', keys: ['e.emp_id'] },
  leftOuter: { from: 'CB_EMP e LEFT OUTER JOIN CB_DEPT d ON d.dept_id = e.dept_id', ...emp('e.'), grp: 'd.loc', keys: ['e.emp_id'] },
  right: { from: 'CB_EMP e RIGHT JOIN CB_DEPT d ON e.dept_id = d.dept_id', ...emp('e.'), grp: 'd.dept_name', dept: 'd.dept_id', keys: ['e.emp_id', 'd.dept_id'] },
  full: { from: 'CB_EMP e FULL OUTER JOIN CB_DEPT d ON e.dept_id = d.dept_id', ...emp('e.'), grp: 'd.dept_name', keys: ['e.emp_id', 'd.dept_id'] },
  using: { from: 'CB_EMP e JOIN CB_DEPT d USING (dept_id)', ...emp('e.'), grp: 'd.dept_name', dept: 'dept_id', keys: ['e.emp_id'] },
  natural: { from: 'CB_EMP e NATURAL JOIN CB_DEPT d', ...emp('e.'), grp: 'd.dept_name', dept: 'dept_id', keys: ['e.emp_id'] },
  comma: { from: 'CB_EMP e, CB_DEPT d', join: 'e.dept_id = d.dept_id', ...emp('e.'), grp: 'd.dept_name', keys: ['e.emp_id'] },
  plus: { from: 'CB_EMP e, CB_DEPT d', join: 'e.dept_id = d.dept_id(+)', ...emp('e.'), grp: 'd.dept_name', keys: ['e.emp_id'] },
  cross: {
    from: 'CB_DEPT d CROSS JOIN CB_GRADE g',
    num: 'g.low_sal',
    text: 'd.dept_name',
    grp: 'g.grade',
    dept: 'd.dept_id',
    date: "DATE '2024-01-01'",
    keys: ['d.dept_id', 'g.grade'],
    corr: 's.emp_id IN (SELECT emp_id FROM CB_EMP x WHERE x.dept_id = d.dept_id)',
  },
  three: {
    from: 'CB_EMP e JOIN CB_DEPT d ON e.dept_id = d.dept_id JOIN CB_SALE s2 ON s2.emp_id = e.emp_id',
    num: 's2.amount',
    text: 'e.name',
    grp: 'd.dept_name',
    dept: 'e.dept_id',
    date: 's2.sold_on',
    keys: ['s2.sale_id'],
    corr: 's.emp_id = e.emp_id',
  },
  threeLeft: {
    from: 'CB_DEPT d LEFT JOIN CB_EMP e ON e.dept_id = d.dept_id LEFT JOIN CB_SALE s2 ON s2.emp_id = e.emp_id',
    num: 's2.amount',
    text: 'e.name',
    grp: 'd.dept_name',
    dept: 'd.dept_id',
    date: 's2.sold_on',
    keys: ['d.dept_id', 'e.emp_id', 's2.sale_id'],
    corr: 's.emp_id = e.emp_id',
  },
  self: { from: 'CB_EMP e JOIN CB_EMP m ON e.mgr_id = m.emp_id', ...emp('e.'), grp: 'm.name', keys: ['e.emp_id'] },
  nonEqui: { from: 'CB_EMP e JOIN CB_GRADE g ON e.salary BETWEEN g.low_sal AND g.high_sal', ...emp('e.'), grp: 'g.grade', keys: ['e.emp_id'] },
  joinView: {
    from: 'CB_EMP e JOIN (SELECT emp_id, SUM(amount) AS total FROM CB_SALE GROUP BY emp_id) t ON t.emp_id = e.emp_id',
    ...emp('e.'),
    num: 't.total',
    keys: ['e.emp_id'],
  },
  joinCte: {
    with: 'WITH t AS (SELECT emp_id, COUNT(*) AS cnt, SUM(amount) AS total FROM CB_SALE GROUP BY emp_id)',
    from: 'CB_EMP e LEFT JOIN t ON t.emp_id = e.emp_id',
    ...emp('e.'),
    num: 't.total',
    keys: ['e.emp_id'],
  },
}

// ── 절의 형태 ─────────────────────────────────────────────────────
const WHERE = {
  cmp: (c) => `${c.num} > 2500`,
  and: (c) => `${c.num} > 2500 AND ${c.dept} IS NOT NULL`,
  or: (c) => `${c.text} LIKE 'K%' OR ${c.num} IS NULL`,
  not: (c) => `NOT (${c.num} < 3000)`,
  inList: (c) => `${c.dept} IN (10, 20)`,
  notIn: (c) => `${c.dept} NOT IN (30, 40)`,
  inSub: (c) => `${c.dept} IN (SELECT dept_id FROM CB_DEPT WHERE loc = '서울')`,
  exists: (c) => `EXISTS (SELECT 1 FROM CB_SALE s WHERE ${c.corr})`,
  notExists: (c) => `NOT EXISTS (SELECT 1 FROM CB_SALE s WHERE ${c.corr} AND s.amount > 1000)`,
  between: (c) => `${c.num} BETWEEN 2000 AND 4000`,
  scalar: (c) => `${c.num} > (SELECT AVG(salary) FROM CB_EMP)`,
  all: (c) => `${c.num} >= ALL (SELECT salary FROM CB_EMP WHERE dept_id = 20)`,
  any: (c) => `${c.num} = ANY (SELECT low_sal FROM CB_GRADE)`,
  date: (c) => `${c.date} >= DATE '2021-01-01'`,
  func: (c) => `UPPER(${c.text}) LIKE '%I%'`,
  isNull: (c) => `${c.num} IS NULL`,
  empty: () => `1 = 0`,
  coalesce: (c) => `COALESCE(${c.num}, 0) < 3000`,
}

const where = (c, w) => {
  const parts = [c.join, w ? WHERE[w](c) : null].filter(Boolean)
  // 쉼표 조인의 조건과 함께 쓸 때 OR가 섞이면 괄호로 묶는다
  return parts.length ? ` WHERE ${parts.map((p) => (parts.length > 1 ? `(${p})` : p)).join(' AND ')}` : ''
}

const order = (exprs) => exprs.join(', ')

// ── (A) 절 조합 ──────────────────────────────────────────────────
const CLAUSES = ['where', 'group', 'having', 'distinct', 'order', 'limit', 'window']

function clauseSql(c, on, d) {
  const sel = []
  let orderBy = []
  if (on.group) {
    sel.push(`${c.grp} AS g`, 'COUNT(*) AS cnt', `SUM(${c.num}) AS total`)
    if (on.window) sel.push('RANK() OVER (ORDER BY COUNT(*) DESC) AS rk')
    orderBy = ['g NULLS FIRST', 'cnt', 'total']
    if (on.window) orderBy.push('rk')
  } else if (on.distinct) {
    sel.push(`${c.grp} AS g`)
    if (on.window) sel.push(`COUNT(*) OVER (PARTITION BY ${c.grp}) AS cnt`)
    orderBy = ['g NULLS FIRST']
    if (on.window) orderBy.push('cnt')
  } else {
    sel.push(`${c.keys[0]} AS id`, `${c.text} AS nm`, `${c.num} AS amt`)
    c.keys.slice(1).forEach((k, i) => sel.push(`${k} AS k${i + 2}`))
    if (on.window) sel.push(`ROW_NUMBER() OVER (ORDER BY ${c.num} DESC NULLS LAST, ${c.keys.join(', ')}) AS rn`)
    orderBy = ['amt DESC NULLS LAST', 'id', 'nm', ...c.keys.slice(1).map((_, i) => `k${i + 2}`)]
    if (on.window) orderBy.push('rn')
  }
  let sql = `${c.with ? `${c.with} ` : ''}SELECT ${on.distinct ? 'DISTINCT ' : ''}${sel.join(', ')} FROM ${c.from}`
  sql += where(c, on.where ? (on.group ? 'cmp' : 'or') : null)
  if (on.group) sql += ` GROUP BY ${c.grp}`
  if (on.having) sql += ' HAVING COUNT(*) > 1'
  if (on.order) sql += ` ORDER BY ${order(orderBy)}`
  if (on.limit) sql += ` ${d.limit(3)}`
  // ORDER BY는 늘 출력 열 전부로 정렬한다: 순서가 하나로 정해진다
  return { sql, exact: !on.limit || on.order, ordered: !!on.order }
}

export function clauseCases(engine) {
  const d = DIALECT[engine]
  const out = []
  const sources = ['alias', 'view', 'cte', 'inner', 'left', 'full', 'three', 'comma']
  for (let mask = 0; mask < 1 << CLAUSES.length; mask++) {
    const on = Object.fromEntries(CLAUSES.map((k, i) => [k, !!(mask & (1 << i))]))
    if (on.having && !on.group) continue
    for (const s of sources) {
      const { sql, exact, ordered } = clauseSql(SOURCES[s], on, d)
      const name = CLAUSES.filter((k) => on[k]).join('+') || 'plain'
      out.push({ id: `A:${s}:${name}`, sql, kind: 'select', exact, ordered })
    }
  }
  return out
}

// ── (B) 짝 조합 ──────────────────────────────────────────────────
// SELECT 형태(그룹 형태 포함). 각 형태는 { sel, group?, having?, outs(순서용 별칭), distinct? }
const PROJ = {
  star: () => ({ sel: '*', outs: null }),
  aliasStar: (c) => (c.from.includes(' e') && !c.from.startsWith('(') ? { sel: 'e.*', outs: null } : { sel: '*', outs: null }),
  cols: (c) => ({ sel: `${c.keys[0]} AS id, ${c.text} AS nm`, outs: ['id', 'nm'] }),
  expr: (c) => ({ sel: `${c.keys[0]} AS id, ${c.num} * 1.1 AS raised, ${c.num} - 100 AS cut`, outs: ['id', 'raised', 'cut'] }),
  caseWhen: (c) => ({
    sel: `${c.keys[0]} AS id, CASE WHEN ${c.num} >= 4000 THEN 'HIGH' WHEN ${c.num} >= 2500 THEN 'MID' ELSE 'LOW' END AS band`,
    outs: ['id', 'band'],
  }),
  scalarSel: (c) => ({ sel: `${c.keys[0]} AS id, (SELECT COUNT(*) FROM CB_SALE s WHERE ${c.corr}) AS sales`, outs: ['id', 'sales'] }),
  concat: (c) => ({ sel: `${c.keys[0]} AS id, ${c.text} || '/' || ${c.dept} AS label`, outs: ['id', 'label'] }),
  coalesceSel: (c) => ({ sel: `${c.keys[0]} AS id, COALESCE(${c.num}, 0) AS amt`, outs: ['id', 'amt'] }),
  quotedAlias: (c) => ({ sel: `${c.keys[0]} AS "번호", ${c.text} AS "이름 (영문)"`, outs: ['"번호"', '"이름 (영문)"'] }),
  rowNumber: (c) => ({ sel: `${c.keys[0]} AS id, ROW_NUMBER() OVER (ORDER BY ${c.num} NULLS LAST, ${c.keys.join(', ')}) AS rn`, outs: ['rn', 'id'] }),
  sumOver: (c) => ({ sel: `${c.keys[0]} AS id, ${c.num} AS amt, SUM(${c.num}) OVER (PARTITION BY ${c.grp}) AS part_total`, outs: ['id', 'amt', 'part_total'] }),
  rank: (c) => ({ sel: `${c.keys[0]} AS id, RANK() OVER (PARTITION BY ${c.grp} ORDER BY ${c.num} DESC NULLS LAST) AS rk`, outs: ['id', 'rk'] }),
  lag: (c) => ({ sel: `${c.keys[0]} AS id, LAG(${c.num}) OVER (ORDER BY ${c.keys.join(', ')}) AS prev_amt`, outs: ['id', 'prev_amt'] }),
  runSum: (c) => ({
    sel: `${c.keys[0]} AS id, SUM(${c.num}) OVER (ORDER BY ${c.keys.join(', ')} ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) AS run`,
    outs: ['id', 'run'],
  }),
  distinct: (c) => ({ sel: `DISTINCT ${c.grp} AS g`, outs: ['g'] }),
  distinctWindow: (c) => ({ sel: `DISTINCT ${c.grp} AS g, COUNT(*) OVER (PARTITION BY ${c.grp}) AS cnt`, outs: ['g', 'cnt'] }),
  group: (c) => ({ sel: `${c.grp} AS g, COUNT(*) AS cnt`, group: c.grp, outs: ['g', 'cnt'] }),
  groupAgg: (c) => ({ sel: `${c.grp} AS g, SUM(${c.num}) AS total, AVG(${c.num}) AS avg_amt, MIN(${c.num}) AS lo, MAX(${c.num}) AS hi`, group: c.grp, outs: ['g', 'total', 'avg_amt', 'lo', 'hi'] }),
  groupMulti: (c) => ({ sel: `${c.grp} AS g, ${c.dept} AS dpt, COUNT(*) AS cnt`, group: `${c.grp}, ${c.dept}`, outs: ['g', 'dpt', 'cnt'] }),
  countDistinct: (c) => ({ sel: `${c.grp} AS g, COUNT(DISTINCT ${c.text}) AS names`, group: c.grp, outs: ['g', 'names'] }),
  groupHaving: (c) => ({ sel: `${c.grp} AS g, COUNT(*) AS cnt`, group: c.grp, having: `SUM(${c.num}) > 3000`, outs: ['g', 'cnt'] }),
  rollup: (c) => ({ sel: `${c.grp} AS g, COUNT(*) AS cnt`, group: `ROLLUP(${c.grp})`, outs: ['g', 'cnt'] }),
  cube: (c) => ({ sel: `${c.grp} AS g, ${c.dept} AS dpt, COUNT(*) AS cnt`, group: `CUBE(${c.grp}, ${c.dept})`, outs: ['g', 'dpt', 'cnt'] }),
  groupingSets: (c) => ({ sel: `${c.grp} AS g, COUNT(*) AS cnt`, group: `GROUPING SETS ((${c.grp}), ())`, outs: ['g', 'cnt'] }),
  groupExpr: (c) => ({ sel: `EXTRACT(YEAR FROM ${c.date}) AS yr, COUNT(*) AS cnt`, group: `EXTRACT(YEAR FROM ${c.date})`, outs: ['yr', 'cnt'] }),
  aggOnly: (c) => ({ sel: `COUNT(*) AS cnt, SUM(${c.num}) AS total`, outs: ['cnt', 'total'] }),
  rankGroup: (c) => ({ sel: `${c.grp} AS g, COUNT(*) AS cnt, RANK() OVER (ORDER BY COUNT(*) DESC) AS rk`, group: c.grp, outs: ['g', 'cnt', 'rk'] }),
}

// ORDER BY 형태: all이면 출력 열 전부로 순서를 하나로 정한다(행 제한과 같이 써도 결과가 하나)
const ORDER = {
  none: () => ({ sql: '', all: false }),
  outs: (c, outs) => (outs ? { sql: ` ORDER BY ${outs.map((o, i) => (i === 0 ? `${o} DESC NULLS LAST` : o)).join(', ')}`, all: true } : { sql: ` ORDER BY ${c.keys.join(', ')}`, all: !c.from.includes(' JOIN ') || c.keys.length > 0 }),
  position: (_c, outs) => ({ sql: outs ? ` ORDER BY ${outs.map((_, i) => i + 1).join(', ')}` : ' ORDER BY 1', all: !!outs }),
  nullsFirst: (_c, outs) => ({ sql: ` ORDER BY ${outs ? outs.map((o) => `${o} NULLS FIRST`).join(', ') : '1 NULLS FIRST'}`, all: !!outs }),
  column: (c) => ({ sql: ` ORDER BY ${c.text} DESC`, all: false }),
  expr: (c) => ({ sql: ` ORDER BY ${c.num} * -1, ${c.keys.join(', ')}`, all: false }),
}

const LIMIT = {
  none: { sql: () => '' },
  fetch: { sql: () => ' FETCH FIRST 3 ROWS ONLY' },
  offsetFetch: { sql: () => ' OFFSET 2 ROWS FETCH NEXT 3 ROWS ONLY' },
  limit: { sql: () => ' LIMIT 3' },
  limitOffset: { sql: () => ' LIMIT 3 OFFSET 2' },
  ties: { sql: () => ' FETCH FIRST 2 ROWS WITH TIES', needsOrder: true },
  percent: { sql: () => ' FETCH FIRST 30 PERCENT ROWS ONLY' },
  rownum: { where: 'ROWNUM <= 3' },
}

/** 모든 두 차원의 모든 짝이 한 번은 나오도록 고른다(욕심쟁이 방식, 같은 씨앗이면 같은 결과). */
function allPairs(dims) {
  const names = Object.keys(dims)
  const values = names.map((n) => dims[n])
  const uncovered = new Set()
  for (let i = 0; i < names.length; i++)
    for (let j = i + 1; j < names.length; j++)
      for (const a of values[i]) for (const b of values[j]) uncovered.add(`${i}=${a}|${j}=${b}`)
  let seed = 7
  const rand = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648)
  const rows = []
  while (uncovered.size) {
    let best = null
    let bestScore = -1
    for (let t = 0; t < 60; t++) {
      // 아직 안 나온 짝 하나에서 출발해 나머지를 무작위로 채운다
      const pick = [...uncovered][Math.floor(rand() * uncovered.size)]
      const row = values.map((v) => v[Math.floor(rand() * v.length)])
      for (const part of pick.split('|')) {
        const [i, v] = part.split('=')
        row[Number(i)] = v
      }
      let score = 0
      for (let i = 0; i < names.length; i++) for (let j = i + 1; j < names.length; j++) if (uncovered.has(`${i}=${row[i]}|${j}=${row[j]}`)) score++
      if (score > bestScore) {
        best = row
        bestScore = score
      }
    }
    for (let i = 0; i < names.length; i++) for (let j = i + 1; j < names.length; j++) uncovered.delete(`${i}=${best[i]}|${j}=${best[j]}`)
    rows.push(Object.fromEntries(names.map((n, i) => [n, best[i]])))
  }
  return rows
}

export function pairCases() {
  const rows = allPairs({
    src: Object.keys(SOURCES),
    where: ['none', ...Object.keys(WHERE)],
    proj: Object.keys(PROJ),
    order: Object.keys(ORDER),
    limit: Object.keys(LIMIT),
  })
  return rows.map((r) => {
    const c = SOURCES[r.src]
    const p = PROJ[r.proj](c)
    const lim = LIMIT[r.limit]
    let sql = `${c.with ? `${c.with} ` : ''}SELECT ${p.sel} FROM ${c.from}`
    const conds = [c.join, r.where === 'none' ? null : WHERE[r.where](c), lim.where].filter(Boolean)
    if (conds.length) sql += ` WHERE ${conds.map((x) => (conds.length > 1 ? `(${x})` : x)).join(' AND ')}`
    if (p.group) sql += ` GROUP BY ${p.group}`
    if (p.having) sql += ` HAVING ${p.having}`
    let o = ORDER[r.order](c, p.outs)
    if (lim.needsOrder && !o.sql) o = ORDER.outs(c, p.outs)
    sql += o.sql
    if (lim.sql) sql += lim.sql()
    const limited = r.limit !== 'none'
    // ROWNUM으로 고르면 DB가 읽는 순서에 따라 행이 달라질 수 있어(실행할 때마다) 행 수·행은 비교하지 않는다
    return { id: `B:${r.src}:${r.where}:${r.proj}:${r.order}:${r.limit}`, sql, kind: 'select', exact: !limited || (o.all && r.limit !== 'rownum'), ordered: o.all && r.limit !== 'rownum', nondet: r.limit === 'rownum' }
  })
}

// ── (C) 따로 모은 것 ──────────────────────────────────────────────
export function specialCases(engine) {
  const d = DIALECT[engine]
  const S = (id, sql, exact = true) => ({ id: `C:${id}`, sql, kind: 'select', exact })
  const M = (id, sql) => ({ id: `C:${id}`, sql, kind: 'dml', exact: true })
  // ORDER BY가 순서를 하나로 정하는 문장(겹치지 않는 키나 출력 열 전부로 정렬): 행 순서까지 비교한다
  const O = (id, sql) => ({ ...S(id, sql), ordered: true })
  return [
    // 집합 연산
    S('union', 'SELECT dept_id FROM CB_EMP UNION SELECT dept_id FROM CB_DEPT'),
    S('unionAll', 'SELECT dept_id FROM CB_EMP UNION ALL SELECT dept_id FROM CB_DEPT'),
    S('intersect', 'SELECT dept_id FROM CB_EMP INTERSECT SELECT dept_id FROM CB_DEPT'),
    S('minus', `SELECT dept_id FROM CB_DEPT ${d.minus} SELECT dept_id FROM CB_EMP`),
    S('minusKw', 'SELECT dept_id FROM CB_DEPT MINUS SELECT dept_id FROM CB_EMP'),
    S('exceptKw', 'SELECT dept_id FROM CB_DEPT EXCEPT SELECT dept_id FROM CB_EMP'),
    O('unionOrder', 'SELECT emp_id AS id, name FROM CB_EMP UNION ALL SELECT dept_id, dept_name FROM CB_DEPT ORDER BY 1, 2'),
    S('unionOrderAlias', 'SELECT emp_id AS id, name FROM CB_EMP WHERE salary > 3000 UNION SELECT dept_id, dept_name FROM CB_DEPT ORDER BY id DESC'),
    S('union3', 'SELECT dept_id FROM CB_EMP UNION SELECT dept_id FROM CB_DEPT UNION ALL SELECT 99' + d.dual),
    S('unionMixed', `SELECT dept_id FROM CB_DEPT ${d.minus} SELECT dept_id FROM CB_EMP UNION SELECT 10${d.dual}`),
    S('unionParen', '(SELECT dept_id FROM CB_EMP) UNION (SELECT dept_id FROM CB_DEPT)'),
    S('unionGroup', 'SELECT dept_id, COUNT(*) FROM CB_EMP GROUP BY dept_id UNION ALL SELECT dept_id, 0 FROM CB_DEPT'),
    S('unionJoin', 'SELECT e.name FROM CB_EMP e JOIN CB_DEPT d ON e.dept_id = d.dept_id UNION SELECT dept_name FROM CB_DEPT'),
    S('unionWith', 'WITH v AS (SELECT dept_id FROM CB_EMP) SELECT dept_id FROM v UNION SELECT dept_id FROM CB_DEPT'),
    S('unionInView', 'SELECT COUNT(*) AS n FROM (SELECT dept_id FROM CB_EMP UNION SELECT dept_id FROM CB_DEPT) u'),
    O('unionLimit', `SELECT emp_id FROM CB_EMP UNION ALL SELECT dept_id FROM CB_DEPT ORDER BY 1 ${d.limit(4)}`),
    S('unionColsMismatch', 'SELECT emp_id, name FROM CB_EMP UNION SELECT dept_id FROM CB_DEPT'),
    S('unionTypeMismatch', 'SELECT name FROM CB_EMP UNION SELECT hired FROM CB_EMP'),
    S('unionEmpty', 'SELECT emp_id FROM CB_EMP WHERE 1 = 0 UNION SELECT dept_id FROM CB_DEPT WHERE 1 = 0'),

    // 서브쿼리 자리
    S('subInSelect', 'SELECT d.dept_name, (SELECT COUNT(*) FROM CB_EMP e WHERE e.dept_id = d.dept_id) AS cnt FROM CB_DEPT d'),
    S('subMaxSelect', 'SELECT e.name, (SELECT MAX(amount) FROM CB_SALE s WHERE s.emp_id = e.emp_id) AS best FROM CB_EMP e'),
    S('subHaving', 'SELECT dept_id, AVG(salary) FROM CB_EMP GROUP BY dept_id HAVING AVG(salary) > (SELECT AVG(salary) FROM CB_EMP)'),
    S('subNestedIn', "SELECT name FROM CB_EMP WHERE dept_id IN (SELECT dept_id FROM CB_DEPT WHERE loc IN (SELECT loc FROM CB_DEPT WHERE dept_name = '영업'))"),
    S('subCorrelatedCmp', 'SELECT e.name, e.salary FROM CB_EMP e WHERE e.salary > (SELECT AVG(x.salary) FROM CB_EMP x WHERE x.dept_id = e.dept_id)'),
    S('subScalarTooMany', 'SELECT name FROM CB_EMP WHERE salary = (SELECT salary FROM CB_EMP)'),
    S('subInMulti', 'SELECT name FROM CB_EMP WHERE (dept_id, grade) IN (SELECT dept_id, grade FROM CB_EMP WHERE salary > 4000)'),
    S('subFromThree', 'SELECT * FROM (SELECT * FROM (SELECT * FROM (SELECT emp_id, salary FROM CB_EMP) a) b WHERE salary > 2000) c'),
    S('subFromAgg', 'SELECT v.dept_id, v.cnt FROM (SELECT dept_id, COUNT(*) AS cnt FROM CB_EMP GROUP BY dept_id) v WHERE v.cnt > 1'),
    S('subFromNoAlias', 'SELECT * FROM (SELECT emp_id, name FROM CB_EMP WHERE salary > 3000)'),
    S('subTwoViews', 'SELECT a.dept_id, a.cnt, b.total FROM (SELECT dept_id, COUNT(*) cnt FROM CB_EMP GROUP BY dept_id) a JOIN (SELECT e.dept_id, SUM(s.amount) total FROM CB_SALE s JOIN CB_EMP e ON e.emp_id = s.emp_id GROUP BY e.dept_id) b ON a.dept_id = b.dept_id'),
    O('withChain', 'WITH a AS (SELECT dept_id, salary FROM CB_EMP), b AS (SELECT dept_id, SUM(salary) AS total FROM a GROUP BY dept_id), c AS (SELECT * FROM b WHERE total > 3000) SELECT * FROM c ORDER BY dept_id'),
    S('withColumns', 'WITH v (id, pay) AS (SELECT emp_id, salary FROM CB_EMP) SELECT id, pay FROM v WHERE pay > 3000'),
    S('withUsedTwice', 'WITH v AS (SELECT dept_id, COUNT(*) AS cnt FROM CB_EMP GROUP BY dept_id) SELECT a.dept_id, a.cnt, b.cnt FROM v a JOIN v b ON a.dept_id = b.dept_id'),
    S('withJoinTable', 'WITH big AS (SELECT * FROM CB_EMP WHERE salary >= 3000) SELECT big.name, d.dept_name FROM big JOIN CB_DEPT d ON d.dept_id = big.dept_id'),
    S('withExists', 'WITH s AS (SELECT DISTINCT emp_id FROM CB_SALE) SELECT name FROM CB_EMP e WHERE EXISTS (SELECT 1 FROM s WHERE s.emp_id = e.emp_id)'),

    // 계층·재귀
    S('connectBy', 'SELECT emp_id, name, mgr_id, LEVEL FROM CB_EMP START WITH mgr_id IS NULL CONNECT BY PRIOR emp_id = mgr_id'),
    S('connectByOrder', 'SELECT LPAD(name, LENGTH(name) + (LEVEL - 1) * 2) AS tree FROM CB_EMP START WITH mgr_id IS NULL CONNECT BY PRIOR emp_id = mgr_id ORDER SIBLINGS BY name'),
    S('connectByPath', "SELECT name, SYS_CONNECT_BY_PATH(name, '/') AS path FROM CB_EMP START WITH emp_id = 101 CONNECT BY PRIOR emp_id = mgr_id"),
    S('connectByWhere', 'SELECT emp_id, LEVEL FROM CB_EMP WHERE salary > 2000 START WITH mgr_id IS NULL CONNECT BY PRIOR emp_id = mgr_id'),
    S('connectByLevel', `SELECT LEVEL AS n FROM dual CONNECT BY LEVEL <= 5`),
    O('recursiveStd', 'WITH RECURSIVE t (emp_id, name, depth) AS (SELECT emp_id, name, 1 FROM CB_EMP WHERE mgr_id IS NULL UNION ALL SELECT e.emp_id, e.name, t.depth + 1 FROM CB_EMP e JOIN t ON e.mgr_id = t.emp_id) SELECT * FROM t ORDER BY depth, emp_id'),
    O('recursiveOracle', 'WITH t (emp_id, name, depth) AS (SELECT emp_id, name, 1 FROM CB_EMP WHERE mgr_id IS NULL UNION ALL SELECT e.emp_id, e.name, t.depth + 1 FROM CB_EMP e JOIN t ON e.mgr_id = t.emp_id) SELECT * FROM t ORDER BY depth, emp_id'),

    // PIVOT
    S('pivotOracle', "SELECT * FROM (SELECT region, EXTRACT(YEAR FROM sold_on) AS yr, amount FROM CB_SALE) PIVOT (SUM(amount) FOR region IN ('동' AS east, '서' AS west))"),
    S('unpivotOracle', "SELECT * FROM (SELECT dept_id, 1 AS q1, 2 AS q2 FROM CB_DEPT) UNPIVOT (val FOR q IN (q1, q2))"),
    S('pivotDuck', 'PIVOT CB_SALE ON region USING SUM(amount) GROUP BY emp_id'),
    S('pivotDuckSel', 'PIVOT (SELECT region, emp_id, amount FROM CB_SALE) ON region USING SUM(amount)'),
    S('unpivotDuck', 'UNPIVOT (SELECT dept_id, 1 AS q1, 2 AS q2 FROM CB_DEPT) ON q1, q2 INTO NAME q VALUE val'),

    // SELECT로 시작하지 않는 조회·엔진 고유 문법
    S('fromFirst', 'FROM CB_EMP SELECT emp_id, name WHERE salary > 3000'),
    S('valuesTable', 'SELECT * FROM (VALUES (1, 2), (3, 4)) AS t(a, b)'),
    S('valuesBare', 'VALUES (1, 2), (3, 4)'),
    S('parenSelect', '(SELECT emp_id FROM CB_EMP WHERE salary > 4000)'),
    S('qualify', 'SELECT emp_id, dept_id, salary FROM CB_EMP QUALIFY ROW_NUMBER() OVER (PARTITION BY dept_id ORDER BY salary DESC NULLS LAST, emp_id) = 1'),
    S('dual', 'SELECT 1 AS one, SYSDATE - SYSDATE AS zero FROM dual'),
    S('noFrom', "SELECT 1 + 1 AS two, 'a' || 'b' AS ab"),
    S('rownumOuter', 'SELECT * FROM (SELECT emp_id, salary FROM CB_EMP ORDER BY salary DESC NULLS LAST, emp_id) WHERE ROWNUM <= 3'),
    { ...S('rownumSelect', 'SELECT ROWNUM AS rn, name FROM CB_EMP WHERE ROWNUM <= 4', false), nondet: true },
    S('lateral', 'SELECT d.dept_name, t.top_pay FROM CB_DEPT d, LATERAL (SELECT MAX(salary) AS top_pay FROM CB_EMP e WHERE e.dept_id = d.dept_id) t'),
    S('listagg', "SELECT dept_id, LISTAGG(name, ',') WITHIN GROUP (ORDER BY name) AS names FROM CB_EMP GROUP BY dept_id"),
    S('stringAgg', "SELECT dept_id, STRING_AGG(name, ',' ORDER BY name) AS names FROM CB_EMP GROUP BY dept_id"),
    S('nvlDecode', "SELECT emp_id, NVL(salary, 0) AS pay, DECODE(grade, 'A', '상', 'B', '중', '하') AS lvl FROM CB_EMP"),
    S('toChar', "SELECT emp_id, TO_CHAR(hired, 'YYYY-MM') AS ym FROM CB_EMP"),
    S('castDate', "SELECT emp_id, CAST(hired AS VARCHAR(20)) AS h FROM CB_EMP WHERE hired < DATE '2022-06-30'"),
    S('windowFrame', 'SELECT sale_id, AVG(amount) OVER (PARTITION BY emp_id ORDER BY sold_on, sale_id ROWS BETWEEN 1 PRECEDING AND 1 FOLLOWING) AS moving FROM CB_SALE'),
    S('windowNamed', 'SELECT sale_id, SUM(amount) OVER w AS run FROM CB_SALE WINDOW w AS (ORDER BY sale_id)'),
    S('windowNtile', 'SELECT emp_id, NTILE(3) OVER (ORDER BY salary NULLS LAST, emp_id) AS bucket, DENSE_RANK() OVER (ORDER BY dept_id) AS dr FROM CB_EMP'),
    S('windowFirstValue', 'SELECT emp_id, FIRST_VALUE(name) OVER (PARTITION BY dept_id ORDER BY emp_id) AS first_name, LEAD(salary, 1, 0) OVER (ORDER BY emp_id) AS next_pay FROM CB_EMP'),
    S('windowWhereGroup', 'SELECT dept_id, SUM(salary) AS total, SUM(SUM(salary)) OVER () AS grand FROM CB_EMP WHERE salary IS NOT NULL GROUP BY dept_id'),
    S('groupingFn', 'SELECT dept_id, grade, GROUPING(dept_id) AS gd, COUNT(*) FROM CB_EMP GROUP BY ROLLUP(dept_id, grade)'),
    S('distinctOrderOther', 'SELECT DISTINCT dept_id FROM CB_EMP ORDER BY salary'),
    S('countStarEmpty', 'SELECT COUNT(*), MAX(salary) FROM CB_EMP WHERE 1 = 0'),
    S('selectNullCmp', 'SELECT name FROM CB_EMP WHERE salary = NULL'),
    S('inEmptyResult', 'SELECT name FROM CB_EMP WHERE dept_id IN (SELECT dept_id FROM CB_DEPT WHERE 1 = 0)'),
    S('notInWithNull', 'SELECT dept_name FROM CB_DEPT WHERE dept_id NOT IN (SELECT dept_id FROM CB_EMP)'),
    S('joinOnOr', 'SELECT e.name, d.dept_name FROM CB_EMP e JOIN CB_DEPT d ON e.dept_id = d.dept_id OR d.loc IS NULL'),
    S('joinOnFunc', 'SELECT e.name, g.grade FROM CB_EMP e JOIN CB_GRADE g ON UPPER(e.grade) = g.grade'),
    S('joinFourTables', 'SELECT e.name, d.dept_name, s.amount, g.grade FROM CB_EMP e JOIN CB_DEPT d ON d.dept_id = e.dept_id JOIN CB_SALE s ON s.emp_id = e.emp_id JOIN CB_GRADE g ON e.salary BETWEEN g.low_sal AND g.high_sal'),
    S('joinMixedKinds', 'SELECT d.dept_name, e.name, s.amount FROM CB_DEPT d LEFT JOIN CB_EMP e ON e.dept_id = d.dept_id JOIN CB_SALE s ON s.emp_id = e.emp_id'),
    S('joinRightThenLeft', 'SELECT d.dept_name, e.name FROM CB_EMP e RIGHT JOIN CB_DEPT d ON e.dept_id = d.dept_id LEFT JOIN CB_SALE s ON s.emp_id = e.emp_id WHERE s.sale_id IS NULL'),
    S('selfLeft', 'SELECT e.name, m.name AS boss FROM CB_EMP e LEFT JOIN CB_EMP m ON e.mgr_id = m.emp_id'),
    S('crossComma', 'SELECT d.dept_id, g.grade FROM CB_DEPT d, CB_GRADE g'),
    S('commaThree', 'SELECT e.name, d.dept_name, s.amount FROM CB_EMP e, CB_DEPT d, CB_SALE s WHERE e.dept_id = d.dept_id AND s.emp_id = e.emp_id AND s.amount > 500'),
    S('plusLeftWhere', "SELECT e.name, d.dept_name FROM CB_EMP e, CB_DEPT d WHERE e.dept_id = d.dept_id(+) AND e.salary > 2000"),
    S('usingTwo', 'SELECT dept_id, e.name, d.loc FROM CB_EMP e JOIN CB_DEPT d USING (dept_id) WHERE dept_id > 10'),
    S('usingQualified', 'SELECT e.dept_id FROM CB_EMP e JOIN CB_DEPT d USING (dept_id)'),

    // 쓰기 습관
    S('lowercase', 'select e.name, d.dept_name from cb_emp e join cb_dept d on e.dept_id = d.dept_id where e.salary > 3000 order by 1'),
    S('mixedCase', 'SeLeCt Name, Salary FrOm Cb_Emp WhErE Salary > 3000'),
    S('newlines', 'SELECT\n  e.name,\n  d.dept_name\nFROM\n  CB_EMP e\n  JOIN CB_DEPT d\n    ON e.dept_id = d.dept_id\nWHERE\n  e.salary > 3000\nORDER BY\n  e.name'),
    S('tabsSpaces', 'SELECT\tname ,  salary\tFROM\t  CB_EMP   WHERE   salary >  3000'),
    S('lineComment', 'SELECT name -- 이름\n, salary -- 급여\nFROM CB_EMP -- 사원\nWHERE salary > 3000'),
    S('blockComment', 'SELECT /* 이름 */ name, salary FROM /* 사원 */ CB_EMP WHERE /* 조건 */ salary > 3000'),
    S('hint', 'SELECT /*+ FULL(e) */ e.name FROM CB_EMP e WHERE e.salary > 3000'),
    S('semicolon', 'SELECT name FROM CB_EMP WHERE salary > 3000;'),
    S('semicolonSpace', 'SELECT name FROM CB_EMP WHERE salary > 3000 ;  '),
    S('escapedQuote', "SELECT name FROM CB_EMP WHERE name = 'O''Neil'"),
    S('koreanLiteral', "SELECT name FROM CB_EMP WHERE name = '한지민' OR name LIKE '%민'"),
    S('keywordInString', "SELECT name, 'FROM WHERE GROUP BY' AS kw FROM CB_EMP WHERE name <> 'SELECT'"),
    S('quotedKeywordAlias', 'SELECT name AS "SELECT", salary AS "from" FROM CB_EMP'),
    S('negativeDecimal', 'SELECT emp_id, salary * -0.5 AS neg, 1.25e2 AS sci FROM CB_EMP WHERE salary > -1'),
    S('parenWhere', 'SELECT name FROM CB_EMP WHERE ((salary > 2000) AND ((dept_id = 10) OR (dept_id = 20)))'),
    S('nestedFunc', "SELECT UPPER(SUBSTR(TRIM(name), 1, 3)) AS s, ROUND(COALESCE(salary, 0) / 3, 2) AS r FROM CB_EMP"),
    S('caseNested', "SELECT name, CASE WHEN salary IS NULL THEN '없음' ELSE CASE WHEN salary > 4000 THEN '높음' ELSE '보통' END END AS lvl FROM CB_EMP"),
    S('betweenDates', "SELECT name FROM CB_EMP WHERE hired BETWEEN DATE '2020-01-01' AND DATE '2022-12-31'"),
    S('likeEscape', "SELECT name FROM CB_EMP WHERE name LIKE '%!_%' ESCAPE '!'"),
    S('selectStarExtra', 'SELECT e.*, d.dept_name FROM CB_EMP e LEFT JOIN CB_DEPT d ON d.dept_id = e.dept_id'),
    S('countDistinctAll', 'SELECT COUNT(DISTINCT dept_id), COUNT(dept_id), COUNT(*) FROM CB_EMP'),
    O('bigLimit', `SELECT emp_id FROM CB_EMP ORDER BY emp_id ${d.limit(100)}`),
    O('offsetOnly', 'SELECT emp_id FROM CB_EMP ORDER BY emp_id OFFSET 10 ROWS'),
    S('limitZero', `SELECT emp_id FROM CB_EMP ${d.limit(0)}`),

    // 틀린 SQL(DB가 거절하면 변화 칸도 오류를 보여야 한다)
    S('errColumn', 'SELECT nope FROM CB_EMP'),
    S('errTable', 'SELECT * FROM CB_NOPE'),
    S('errAlias', 'SELECT x.name FROM CB_EMP e'),
    S('errAmbiguous', 'SELECT dept_id FROM CB_EMP e JOIN CB_DEPT d ON e.dept_id = d.dept_id'),
    S('errGroup', 'SELECT dept_id, name, COUNT(*) FROM CB_EMP GROUP BY dept_id'),
    S('errAggWhere', 'SELECT name FROM CB_EMP WHERE COUNT(*) > 1'),
    S('errFuncArgs', 'SELECT UPPER(name, 1) FROM CB_EMP'),
    S('errUnknownFunc', 'SELECT NO_SUCH_FN(name) FROM CB_EMP'),
    S('errTypeCmp', "SELECT name FROM CB_EMP WHERE hired > 'abc'"),
    S('errNumberCmp', 'SELECT name FROM CB_EMP WHERE name > 5'),
    S('errDivZero', 'SELECT salary / 0 FROM CB_EMP'),
    S('errHavingNoGroup', 'SELECT name FROM CB_EMP HAVING salary > 1'),
    S('errWindowInWhere', 'SELECT name FROM CB_EMP WHERE ROW_NUMBER() OVER (ORDER BY emp_id) = 1'),
    S('errMissingComma', 'SELECT name salary dept_id FROM CB_EMP'),
    S('errDoubleFrom', 'SELECT name FROM FROM CB_EMP'),
    S('errOrderMissing', 'SELECT name FROM CB_EMP ORDER BY 5'),
    S('errJoinNoOn', 'SELECT * FROM CB_EMP e JOIN CB_DEPT d'),
    S('errOnUnknown', 'SELECT * FROM CB_EMP e JOIN CB_DEPT d ON e.dept_id = d.nope'),
    S('errSubColumn', 'SELECT name FROM CB_EMP WHERE dept_id IN (SELECT nope FROM CB_DEPT)'),
    S('errViewColumn', 'SELECT v.nope FROM (SELECT emp_id FROM CB_EMP) v'),
    S('errCteColumn', 'WITH v AS (SELECT emp_id FROM CB_EMP) SELECT nope FROM v'),
    S('errDistinctWindowGroup', 'SELECT DISTINCT dept_id, COUNT(*) OVER (PARTITION BY nope) FROM CB_EMP'),
    S('errNestedAgg', 'SELECT MAX(COUNT(*)) FROM CB_EMP'),
    S('errInsertInSelect', 'SELECT * FROM CB_EMP WHERE emp_id = (INSERT INTO CB_DEPT VALUES (1))'),
    S('errTrailingAnd', 'SELECT name FROM CB_EMP WHERE salary > 1 AND'),
    S('errUnclosedParen', 'SELECT name FROM CB_EMP WHERE (salary > 1'),
    S('errUnclosedQuote', "SELECT name FROM CB_EMP WHERE name = 'Kim"),

    // DML (DB 판정 뒤 되돌린다)
    M('insertValues', "INSERT INTO CB_DEPT VALUES (60, '홍보', '광주')"),
    M('insertCols', "INSERT INTO CB_DEPT (dept_id, dept_name) VALUES (70, '법무')"),
    M('insertSelect', "INSERT INTO CB_DEPT (dept_id, dept_name, loc) SELECT dept_id + 100, dept_name || '2', loc FROM CB_DEPT WHERE loc = '서울'"),
    M('insertDupKey', "INSERT INTO CB_DEPT VALUES (10, '중복', '서울')"),
    M('insertBadType', "INSERT INTO CB_DEPT VALUES ('abc', '이상', '서울')"),
    M('insertTooMany', "INSERT INTO CB_DEPT VALUES (80, '많음', '서울', 1)"),
    M('insertNullPk', "INSERT INTO CB_DEPT (dept_name) VALUES ('키 없음')"),
    M('updateWhere', 'UPDATE CB_EMP SET salary = salary * 1.1 WHERE dept_id = 10'),
    M('updateAll', 'UPDATE CB_SALE SET amount = amount + 1'),
    M('updateNoMatch', 'UPDATE CB_EMP SET salary = 0 WHERE 1 = 0'),
    M('updateTwoCols', "UPDATE CB_EMP SET salary = 5000, grade = 'A' WHERE emp_id IN (101, 102)"),
    M('updateSubquery', 'UPDATE CB_EMP e SET salary = (SELECT MAX(low_sal) FROM CB_GRADE) WHERE e.salary IS NULL'),
    M('updateCorrelated', 'UPDATE CB_DEPT d SET loc = (SELECT MIN(e.name) FROM CB_EMP e WHERE e.dept_id = d.dept_id) WHERE loc IS NULL'),
    M('updateExists', 'UPDATE CB_EMP e SET grade = \'S\' WHERE EXISTS (SELECT 1 FROM CB_SALE s WHERE s.emp_id = e.emp_id AND s.amount > 2000)'),
    M('updateBadCol', 'UPDATE CB_EMP SET nope = 1 WHERE emp_id = 101'),
    M('updatePkDup', 'UPDATE CB_DEPT SET dept_id = 10 WHERE dept_id = 20'),
    M('deleteWhere', 'DELETE FROM CB_SALE WHERE amount < 500'),
    M('deleteNoFrom', 'DELETE CB_SALE WHERE amount < 500'),
    M('deleteAll', 'DELETE FROM CB_SALE'),
    M('deleteIn', "DELETE FROM CB_SALE WHERE emp_id IN (SELECT emp_id FROM CB_EMP WHERE dept_id = 20)"),
    M('deleteNoMatch', 'DELETE FROM CB_SALE WHERE 1 = 0'),
    M('deleteAlias', 'DELETE FROM CB_SALE s WHERE s.region = \'동\''),
    M('mergeBoth', "MERGE INTO CB_DEPT d USING (SELECT 10 AS dept_id, '영업2' AS dept_name FROM CB_GRADE WHERE grade = 'A' UNION ALL SELECT 90, '신규' FROM CB_GRADE WHERE grade = 'A') s ON (d.dept_id = s.dept_id) WHEN MATCHED THEN UPDATE SET d.dept_name = s.dept_name WHEN NOT MATCHED THEN INSERT (dept_id, dept_name) VALUES (s.dept_id, s.dept_name)"),
    M('mergeUpdateOnly', 'MERGE INTO CB_EMP e USING CB_GRADE g ON (e.grade = g.grade) WHEN MATCHED THEN UPDATE SET e.salary = g.low_sal'),
    M('insertAll', "INSERT ALL INTO CB_DEPT VALUES (61, 'A', NULL) INTO CB_DEPT VALUES (62, 'B', NULL) SELECT * FROM dual"),
    M('insertFirst', "INSERT FIRST WHEN salary > 4000 THEN INTO CB_DEPT (dept_id, dept_name) VALUES (emp_id + 1000, name) SELECT emp_id, name, salary FROM CB_EMP"),
  ]
}

export function allCases(engine) {
  return [...clauseCases(engine), ...pairCases(), ...specialCases(engine)]
}
