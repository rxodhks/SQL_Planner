import type { AskField } from '../components/AskDialog'
import type { Ask } from './substitution'

/** 치환 변수(&이름)를 묻는 창의 내용 */
export function substitutionAsk(asks: Ask[]): { title: string; heading: string; note: string; fields: AskField[] } {
  const repeated = (name: string) => asks.filter((a) => a.name.toUpperCase() === name.toUpperCase() && !a.sticky).length > 1
  const label = (a: Ask) => (repeated(a.name) && !a.sticky ? `${a.name} (${a.nth}번째)` : a.name)
  return {
    title: '치환 변수 입력',
    heading: '치환 변수 값 입력',
    note: '입력한 글이 SQL에 그대로 들어갑니다(SQL*Plus·SQL Developer와 같음). 글자 값이면 SQL에 따옴표를 쓰세요.',
    fields: asks.map((a) => ({
      label: label(a),
      mark: a.sticky ? '&&' : '&',
      help: a.sticky ? `&&${a.name}: 이번 실행 뒤에도 이 값을 씁니다` : undefined,
    })),
  }
}
