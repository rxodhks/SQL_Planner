import { acceptCompletion } from '@codemirror/autocomplete'
import { PLSQL, sql } from '@codemirror/lang-sql'
import { type CompletionData, sqlCompletions } from '../completion'
import { pieceAt } from '../script'
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language'
import { Prec } from '@codemirror/state'
import { EditorView, keymap } from '@codemirror/view'
import { tags as t } from '@lezer/highlight'
import CodeMirror, { type ReactCodeMirrorRef } from '@uiw/react-codemirror'
import { type Ref, useEffect, useImperativeHandle, useMemo, useRef } from 'react'

/** 선택한 글자가 있으면 그 부분만, 없으면 전체를 실행한다. */
/** 실행할 글과 그 글이 입력창에서 시작하는 위치 */
export type RunTarget = { text: string; offset: number }

/**
 * 실행할 부분. 선택했으면 선택한 글, 아니면 커서가 있는 문장, script면 전체.
 * 선택한 글이나 전체에 문장이 여러 개면 실행하는 쪽에서 차례로 나눠 실행한다.
 */
export function runTarget(doc: string, from: number, to: number, script = false): RunTarget | null {
  if (doc.trim() === '') return null
  if (script) return { text: doc, offset: 0 }
  const start = Math.min(from, to)
  const end = Math.max(from, to)
  if (start !== end) return { text: doc.slice(start, end), offset: start }
  const piece = pieceAt(doc, start)
  return piece ? { text: piece.text, offset: piece.from } : null
}

/** 입력창 내용을 밖에서 바꿀 때 쓴다. value를 바꾸면 라이브러리가 입력 직후 약 1초간 반영을 미루기 때문. */
export type SqlEditorHandle = {
  /** 내용을 한 번의 편집으로 바꾼다. onChange가 바로 불리고 Ctrl+Z로 되돌릴 수 있다. */
  replaceAll: (text: string) => void
  /** from~to를 text로 한 번에 바꾸고 바꾼 부분을 고른다(Ctrl+Z로 되돌릴 수 있다). */
  replaceRange: (from: number, to: number, text: string) => void
  /** line줄 column칸으로 커서를 옮긴다(둘 다 1부터). */
  goTo: (line: number, column: number) => void
}

type Props = {
  ref?: Ref<SqlEditorHandle>
  value: string
  onChange: (value: string) => void
  onRun: (target: RunTarget) => void
  onSelectionChange?: (from: number, to: number) => void
  /** 정렬(Shift+Alt+F). 고른 부분이 있으면 from~to, 없으면 from === to */
  onFormat?: (from: number, to: number) => void
  /** 자동완성에 쓸 지금 DB의 테이블·컬럼·관계. 부를 때마다 최신 값을 돌려준다. */
  completion?: () => CompletionData
}

const editorTheme = EditorView.theme(
  {
    '&': { height: '100%', backgroundColor: 'transparent', color: 'var(--text)', fontSize: '13px' },
    '.cm-scroller': { fontFamily: 'var(--font-mono)', lineHeight: '24px' },
    '.cm-content': { caretColor: 'var(--text)' },
    // 가로로 스크롤한 글이 줄 번호 밑으로 비쳐 보이지 않게, 입력창과 같은 바탕을 깐다
    '.cm-gutters': { backgroundColor: 'var(--surface-editor)', color: 'var(--text-muted)', border: 'none' },
    '.cm-activeLine, .cm-activeLineGutter': { backgroundColor: 'rgb(255 255 255 / 0.03)' },
    '&.cm-focused': { outline: 'none' },
    '&.cm-focused .cm-selectionBackground, .cm-selectionBackground, ::selection': {
      backgroundColor: 'var(--surface-raised) !important',
    },
    '.cm-tooltip': { backgroundColor: 'var(--surface-editor)', border: '1px solid var(--line)' },
    // 자동완성 목록: 앱 창과 같은 어두운 바탕, 이름은 고정폭, 설명(타입·관계)은 흐리게
    '.cm-tooltip.cm-tooltip-autocomplete': { borderRadius: '6px', overflow: 'hidden', boxShadow: '0 8px 24px rgb(0 0 0 / 0.35)' },
    '.cm-tooltip.cm-tooltip-autocomplete > ul': { fontFamily: 'var(--font-mono)', fontSize: '12px', maxHeight: '16em' },
    '.cm-tooltip.cm-tooltip-autocomplete > ul > li': { padding: '3px 10px 3px 6px', lineHeight: '20px', color: 'var(--text)' },
    '.cm-tooltip.cm-tooltip-autocomplete > ul > li[aria-selected]': { backgroundColor: 'rgb(138 180 255 / 0.18) !important', color: 'var(--text) !important' },
    '.cm-completionDetail': { fontStyle: 'normal', color: 'var(--text-muted)', marginLeft: '12px', fontFamily: 'var(--font-ui)' },
    '.cm-completionMatchedText': { textDecoration: 'none', color: 'var(--accent-text)', fontWeight: '600' },
    '.cm-completionIcon': { opacity: '0.55', width: '1.4em' },
  },
  { dark: true },
)

const highlight = HighlightStyle.define([
  { tag: t.keyword, color: '#c99bf2' },
  { tag: [t.number, t.bool, t.null], color: '#f2a65a' },
  { tag: t.string, color: '#9fd39a' },
  { tag: [t.lineComment, t.blockComment], color: 'var(--text-muted)', fontStyle: 'italic' },
  { tag: [t.typeName, t.standard(t.name)], color: '#8ab4ff' },
  { tag: t.operator, color: 'var(--text-soft)' },
])

export default function SqlEditor({ ref, value, onChange, onRun, onSelectionChange, onFormat, completion }: Props) {
  const cmRef = useRef<ReactCodeMirrorRef>(null)
  useImperativeHandle(
    ref,
    () => ({
      replaceAll(text) {
        const view = cmRef.current?.view
        if (!view) {
          onChange(text)
          return
        }
        view.dispatch({
          changes: { from: 0, to: view.state.doc.length, insert: text },
          selection: { anchor: text.length },
          userEvent: 'input.replace',
          scrollIntoView: true,
        })
        view.focus()
      },
      replaceRange(from, to, text) {
        const view = cmRef.current?.view
        if (!view) return
        view.dispatch({
          changes: { from, to, insert: text },
          selection: { anchor: from, head: from + text.length },
          userEvent: 'input.format',
          scrollIntoView: true,
        })
        view.focus()
      },
      goTo(line, column) {
        const view = cmRef.current?.view
        if (!view) return
        const l = view.state.doc.line(Math.min(Math.max(line, 1), view.state.doc.lines))
        const pos = Math.min(l.from + Math.max(column, 1) - 1, l.to)
        view.dispatch({ selection: { anchor: pos }, scrollIntoView: true })
        view.focus()
      },
    }),
    [onChange],
  )
  const onRunRef = useRef(onRun)
  onRunRef.current = onRun
  const onFormatRef = useRef(onFormat)
  onFormatRef.current = onFormat
  const onSelectionRef = useRef(onSelectionChange)
  onSelectionRef.current = onSelectionChange
  const completionRef = useRef(completion)
  useEffect(() => {
    completionRef.current = completion
  }, [completion])

  const extensions = useMemo(
    () => [
      sql({ dialect: PLSQL, upperCaseKeywords: true }),
      // SQL 키워드 제안에 더해 테이블·컬럼·관계로 찾은 JOIN 조건을 제안한다(ref는 그릴 때가 아니라 제안할 때 읽는다)
      // oxlint-disable-next-line react/refs
      PLSQL.language.data.of({ autocomplete: sqlCompletions(() => completionRef.current?.() ?? null) }),
      syntaxHighlighting(highlight),
      editorTheme,
      EditorView.contentAttributes.of({ 'aria-label': 'SQL 입력창' }),
      Prec.highest(
        keymap.of([
          {
            // 자동완성 목록이 떠 있으면 Tab은 고른 항목을 넣는다. 목록이 없으면 false를 돌려 원래대로 들여쓴다
            key: 'Tab',
            run: acceptCompletion,
          },
          {
            key: 'Mod-Enter',
            run: (view) => {
              const { from, to } = view.state.selection.main
              const target = runTarget(view.state.doc.toString(), from, to)
              if (target) onRunRef.current(target)
              return true
            },
          },
          {
            // VS Code처럼 Shift+Alt+F는 정렬
            key: 'Shift-Alt-f',
            preventDefault: true,
            run: (view) => {
              const { from, to } = view.state.selection.main
              onFormatRef.current?.(from, to)
              return true
            },
          },
          {
            // SQL Developer처럼 F5는 스크립트 전체 실행(브라우저 새로고침을 막는다).
            key: 'F5',
            preventDefault: true,
            run: (view) => {
              const target = runTarget(view.state.doc.toString(), 0, 0, true)
              if (target) onRunRef.current(target)
              return true
            },
          },
        ]),
      ),
      EditorView.updateListener.of((update) => {
        if (update.selectionSet) {
          const { from, to } = update.state.selection.main
          onSelectionRef.current?.(from, to)
        }
      }),
    ],
    [],
  )

  return (
    <CodeMirror
      ref={cmRef}
      className="sql-editor"
      value={value}
      onChange={onChange}
      extensions={extensions}
      theme="none"
      height="100%"
      basicSetup={{ foldGutter: false, highlightActiveLineGutter: true }}
    />
  )
}
