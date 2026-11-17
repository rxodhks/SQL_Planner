import { PLSQL, sql } from '@codemirror/lang-sql'
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language'
import { Prec } from '@codemirror/state'
import { EditorView, keymap } from '@codemirror/view'
import { tags as t } from '@lezer/highlight'
import CodeMirror, { type ReactCodeMirrorRef } from '@uiw/react-codemirror'
import { type Ref, useImperativeHandle, useMemo, useRef } from 'react'

/** 선택한 글자가 있으면 그 부분만, 없으면 전체를 실행한다. */
export function sqlToRun(doc: string, from: number, to: number): string {
  const start = Math.min(from, to)
  const end = Math.max(from, to)
  return start === end ? doc : doc.slice(start, end)
}

/** 입력창 내용을 밖에서 바꿀 때 쓴다. value를 바꾸면 라이브러리가 입력 직후 약 1초간 반영을 미루기 때문. */
export type SqlEditorHandle = {
  /** 내용을 한 번의 편집으로 바꾼다. onChange가 바로 불리고 Ctrl+Z로 되돌릴 수 있다. */
  replaceAll: (text: string) => void
}

type Props = {
  ref?: Ref<SqlEditorHandle>
  value: string
  onChange: (value: string) => void
  onRun: (sql: string) => void
  onSelectionChange?: (from: number, to: number) => void
}

const editorTheme = EditorView.theme(
  {
    '&': { height: '100%', backgroundColor: 'transparent', color: 'var(--text)', fontSize: '13px' },
    '.cm-scroller': { fontFamily: 'var(--font-mono)', lineHeight: '24px' },
    '.cm-content': { caretColor: 'var(--text)' },
    '.cm-gutters': { backgroundColor: 'transparent', color: 'var(--text-muted)', border: 'none' },
    '.cm-activeLine, .cm-activeLineGutter': { backgroundColor: 'rgb(255 255 255 / 0.03)' },
    '&.cm-focused': { outline: 'none' },
    '&.cm-focused .cm-selectionBackground, .cm-selectionBackground, ::selection': {
      backgroundColor: 'var(--surface-raised) !important',
    },
    '.cm-tooltip': { backgroundColor: 'var(--surface-editor)', border: '1px solid var(--line)' },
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

export default function SqlEditor({ ref, value, onChange, onRun, onSelectionChange }: Props) {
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
    }),
    [onChange],
  )
  const onRunRef = useRef(onRun)
  onRunRef.current = onRun
  const onSelectionRef = useRef(onSelectionChange)
  onSelectionRef.current = onSelectionChange

  const extensions = useMemo(
    () => [
      sql({ dialect: PLSQL, upperCaseKeywords: true }),
      syntaxHighlighting(highlight),
      editorTheme,
      EditorView.contentAttributes.of({ 'aria-label': 'SQL 입력창' }),
      Prec.highest(
        keymap.of([
          {
            key: 'Mod-Enter',
            run: (view) => {
              const { from, to } = view.state.selection.main
              onRunRef.current(sqlToRun(view.state.doc.toString(), from, to))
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
