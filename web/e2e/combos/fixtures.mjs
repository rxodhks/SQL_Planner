// SQL 조합 자동 테스트의 데이터. 세 엔진에 똑같이 만든다(이름이 겹치지 않게 CB_로 시작).
// 일부러 넣은 것: NULL(부서·급여·지역), 짝 없는 행(사원 없는 부서 50, 없는 부서 60을 가리키는 사원),
// 같은 값(급여·지역), 계층(관리자), 한글·작은따옴표·밑줄이 든 이름, 여러 해의 날짜.

export const TABLES = ['CB_SALE', 'CB_EMP', 'CB_DEPT', 'CB_GRADE']

export const DDL = [
  'CREATE TABLE CB_DEPT (dept_id INTEGER PRIMARY KEY, dept_name VARCHAR(30), loc VARCHAR(30))',
  'CREATE TABLE CB_EMP (emp_id INTEGER PRIMARY KEY, name VARCHAR(30), dept_id INTEGER, mgr_id INTEGER, salary DECIMAL(10,2), hired DATE, grade VARCHAR(2))',
  'CREATE TABLE CB_SALE (sale_id INTEGER PRIMARY KEY, emp_id INTEGER, amount DECIMAL(10,2), sold_on DATE, region VARCHAR(10))',
  'CREATE TABLE CB_GRADE (grade VARCHAR(2) PRIMARY KEY, low_sal DECIMAL(10,2), high_sal DECIMAL(10,2))',
]

const q = (v) => (v === null ? 'NULL' : typeof v === 'number' ? String(v) : v.startsWith('DATE ') ? v : `'${v.replace(/'/g, "''")}'`)
const rows = (table, list) => list.map((r) => `INSERT INTO ${table} VALUES (${r.map(q).join(', ')})`)

export const DATA = [
  ...rows('CB_DEPT', [
    [10, '영업', '서울'],
    [20, '개발', '부산'],
    [30, '인사', null],
    [40, '재무', '서울'],
    [50, '연구', '대전'],
  ]),
  ...rows('CB_EMP', [
    [101, 'Kim', 10, null, 5000, "DATE 2019-03-01", 'A'],
    [102, 'Lee', 10, 101, 3000, "DATE 2020-07-15", 'B'],
    [103, 'Park', 20, 101, 4200, "DATE 2020-01-10", 'A'],
    [104, 'Choi', 20, 103, 2500, "DATE 2021-05-20", 'C'],
    [105, 'Jung', 20, 103, 2500, "DATE 2021-11-02", 'C'],
    [106, 'Kang', 30, 101, null, "DATE 2022-02-28", null],
    [107, 'Cho', 30, 106, 2800, "DATE 2022-08-08", 'B'],
    [108, 'Yoon', 40, 101, 3900, "DATE 2018-12-31", 'B'],
    [109, 'Jang', 40, 108, 2100, "DATE 2023-04-01", 'D'],
    [110, "O'Neil", 10, 102, 3300, "DATE 2023-09-09", 'b'],
    [111, 'Lim_x', 60, 102, 1800, "DATE 2024-01-02", 'D'],
    [112, '한지민', null, null, 4500, "DATE 2024-06-30", 'A'],
  ].map((r) => r.map((v) => (typeof v === 'string' && v.startsWith('DATE ') ? `DATE '${v.slice(5)}'` : v)))),
  ...rows('CB_SALE', [
    [1, 101, 1200, '2023-01-05', '동'],
    [2, 101, 800, '2023-02-11', '서'],
    [3, 102, 450, '2023-02-20', '동'],
    [4, 103, 2600, '2023-03-03', '남'],
    [5, 103, 300, '2023-03-15', '동'],
    [6, 104, 1500, '2023-04-01', '서'],
    [7, 104, 1500, '2023-04-01', '서'],
    [8, 105, 950, '2023-05-09', '북'],
    [9, 107, 2200, '2023-06-18', '동'],
    [10, 108, 3100, '2023-07-07', '남'],
    [11, 108, null, '2023-07-30', '남'],
    [12, 110, 700, '2023-08-14', null],
    [13, 111, 120, '2024-01-20', '서'],
    [14, 112, 4100, '2024-07-01', '동'],
    [15, 112, 600, '2024-07-15', '북'],
    [16, 199, 999, '2024-08-01', '서'],
  ].map(([id, e, a, d, r]) => [id, e, a, `DATE '${d}'`, r])),
  ...rows('CB_GRADE', [
    ['A', 4000, 99999],
    ['B', 2800, 3999.99],
    ['C', 2200, 2799.99],
    ['D', 0, 2199.99],
  ]),
]
