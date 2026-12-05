import type { Ask } from '../editor/substitution'
import { substitutionAsk } from '../editor/askSpecs'
import AskDialog from './AskDialog'

/** 치환 변수(&이름) 값을 묻는다. 물은 순서대로 값을 돌려주고, 취소하면 null */
export default function SubstitutionDialog({ asks, onAnswer }: { asks: Ask[]; onAnswer: (values: string[] | null) => void }) {
  return <AskDialog {...substitutionAsk(asks)} onAnswer={onAnswer} />
}
