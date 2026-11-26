// 임시 진단: 오라클에서 그룹 단계 SQL의 모양마다 결과를 본다
const BASE = process.env.BASE_URL ?? 'http://localhost:5173'
const post = async (path, body) => {
  const r = await fetch(BASE + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  return [r.status, await r.text()]
}
console.log(await post('/api/session/connect', { engine: 'ORACLE', host: 'localhost', port: 1521, serviceName: 'FREEPDB1', username: 'planner', password: 'planner' }))
for (const s of ['DROP TABLE D_O', 'CREATE TABLE D_O (no NUMBER, c VARCHAR2(5))', "INSERT INTO D_O VALUES (1,'C1')", "INSERT INTO D_O VALUES (2,'C2')", "INSERT INTO D_O VALUES (3,'C1')"]) await post('/api/query', { sql: s })
const inner = (extra = '') => `SELECT ${extra}(o.c\n) AS "SQLP_G1", (COUNT(*)\n) AS "SQLP_A1", COUNT(*) AS "SQLP_SIZE", 1 AS "SQLP_KEEP", (RANK() OVER (ORDER BY COUNT(*) DESC)\n) AS "SQLP_W1" FROM D_O o GROUP BY (o.c\n)`
const outer = (inn, hint = '') => `SELECT ${hint}"SQLP_GR"."SQLP_G1", "SQLP_GR"."SQLP_A1", "SQLP_GR"."SQLP_SIZE", COUNT(*) OVER () AS "SQLP_TOTAL", "SQLP_GR"."SQLP_W1" FROM (${inn}) "SQLP_GR" ORDER BY "SQLP_GR"."SQLP_SIZE" DESC, "SQLP_GR"."SQLP_G1"`
const sizeAs = (e) => inner().replace('COUNT(*) AS "SQLP_SIZE"', `${e} AS "SQLP_SIZE"`)
const dn = ', ROW_NUMBER() OVER (PARTITION BY "SQLP_GR"."SQLP_KEEP", "SQLP_GR"."SQLP_A1" ORDER BY "SQLP_GR"."SQLP_SIZE" DESC) AS "SQLP_DN", RANK() OVER (PARTITION BY "SQLP_GR"."SQLP_KEEP" ORDER BY "SQLP_GR"."SQLP_SIZE" DESC) AS "SQLP_RANK"'
const withDn = (o) => o.replace(' FROM (', dn + ' FROM (')
const cases = {
  now: outer(inner()),
  sum1: outer(sizeAs('SUM(1)')),
  plus0: outer(sizeAs('COUNT(*) + 0')),
  sum1Dn: withDn(outer(sizeAs('SUM(1)'))),
  plus0Dn: withDn(outer(sizeAs('COUNT(*) + 0'))),
  noTotalDn: withDn(outer(inner()).replace('COUNT(*) OVER () AS "SQLP_TOTAL", ', '')),
  nowDn: withDn(outer(inner())),
  sum1DnNoUserWindow: withDn(outer(sizeAs('SUM(1)').replace(', (RANK() OVER (ORDER BY COUNT(*) DESC)\n) AS "SQLP_W1"', ''))).replace(', "SQLP_GR"."SQLP_W1"', ''),
  twoCountsSum1: outer(sizeAs('SUM(1)').replace('(COUNT(*)\n) AS "SQLP_A1"', '(COUNT(*)\n) AS "SQLP_A1", (COUNT(o.no)\n) AS "SQLP_A2"')),
}
for (const [k, sql] of Object.entries(cases)) {
  const [st, body] = await post('/api/query', { sql })
  console.log(`\n== ${k} (${st})\n${body.slice(0, 400)}`)
}
