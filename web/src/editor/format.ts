import { format, type SqlLanguage } from 'sql-formatter'

/** 연결한 DB에 맞는 정렬 규칙. H2는 오라클 모드로 쓰므로 오라클 규칙 */
function language(engine: string | undefined): SqlLanguage {
  return engine === 'DUCKDB' ? 'duckdb' : 'plsql'
}

/**
 * SQL을 절마다 줄을 나누고 들여 쓴다. 키워드 대소문자는 그대로 둔다.
 * 정렬한 글이 원래 글과 뜻이 같은지(sameMeaning) 확인하고, 다르면 정렬하지 않는다.
 */
export function formatSql(text: string, engine?: string): { text: string } | { error: string } {
  let out: string
  try {
    out = format(text, { language: language(engine), keywordCase: 'preserve', tabWidth: 2 })
  } catch (e) {
    return { error: `정렬하지 않았습니다: ${e instanceof Error ? e.message.split('\n')[0] : String(e)}` }
  }
  if (!sameMeaning(text, out)) {
    return { error: '정렬하지 않았습니다: 정렬하면 SQL의 뜻이 바뀔 수 있는 부분이 있습니다' }
  }
  return { text: out }
}

const WORD = /[\p{L}\p{N}_$#]/u

/**
 * 공백을 뺀 SQL의 뼈대. 문자열·따옴표 이름·오라클 q 문자열은 글자 그대로, -- 주석은 끝(줄바꿈)을 표시한다.
 * 그 밖의 공백은 단어와 단어 사이에서만 하나로 남긴다(select a ≠ selecta).
 */
function skeleton(sql: string): string {
  let out = ''
  let i = 0
  const n = sql.length
  while (i < n) {
    const c = sql[i]
    // 오라클 q'[...]' 문자열
    if ((c === 'q' || c === 'Q') && sql[i + 1] === "'" && i + 2 < n && !WORD.test(out.at(-1) ?? '')) {
      const open = sql[i + 2]
      const close = { '[': ']', '(': ')', '{': '}', '<': '>' }[open] ?? open
      const end = sql.indexOf(close + "'", i + 3)
      const stop = end < 0 ? n : end + 2
      out += sql.slice(i, stop)
      i = stop
      continue
    }
    if (c === "'" || c === '"') {
      let j = i + 1
      while (j < n) {
        if (sql[j] === c) {
          if (sql[j + 1] === c) {
            j += 2
            continue
          }
          break
        }
        j++
      }
      out += sql.slice(i, j + 1)
      i = j + 1
      continue
    }
    if (c === '-' && sql[i + 1] === '-') {
      const end = sql.indexOf('\n', i)
      const stop = end < 0 ? n : end
      out += sql.slice(i, stop).replace(/\s+/g, '') + '⏎'
      i = stop
      continue
    }
    if (c === '/' && sql[i + 1] === '*') {
      const end = sql.indexOf('*/', i + 2)
      const stop = end < 0 ? n : end + 2
      out += sql.slice(i, stop).replace(/\s+/g, '')
      i = stop
      continue
    }
    if (/\s/.test(c)) {
      let j = i
      while (j < n && /\s/.test(sql[j])) j++
      if (WORD.test(out.at(-1) ?? '') && WORD.test(sql[j] ?? '')) out += ' '
      i = j
      continue
    }
    out += c
    i++
  }
  return out
}

/** 공백·줄바꿈·들여쓰기만 다르고 SQL의 뜻은 같은지 */
export function sameMeaning(before: string, after: string): boolean {
  return skeleton(before) === skeleton(after)
}
