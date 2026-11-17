import type { ColumnType } from './api'

export const COLUMN_TYPES: { type: ColumnType; label: string }[] = [
  { type: 'INTEGER', label: '정수' },
  { type: 'DECIMAL', label: '소수' },
  { type: 'DATE', label: '날짜' },
  { type: 'TIMESTAMP', label: '날짜시간' },
  { type: 'TEXT', label: '문자' },
]

export const DELIMITER_LABELS: Record<string, string> = { ',': '쉼표', '\t': '탭', ';': '세미콜론', '|': '세로줄' }

export const CSV_ACCEPT = '.csv,.tsv,.txt,text/csv'

export function isCsvFile(file: File): boolean {
  return /\.(csv|tsv|txt)$/i.test(file.name)
}
