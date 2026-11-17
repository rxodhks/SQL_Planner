import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as api from '../api'
import ImportDialog from './ImportDialog'

vi.mock('../api')

const preview: api.ImportPreview = {
  id: 'abc',
  fileName: '주문.csv',
  tableName: '주문',
  encoding: 'MS949',
  delimiter: ',',
  rowCount: 1234,
  columns: [
    { sourceName: 'id', name: 'ID', type: 'INTEGER', maxLength: 4, scale: 0 },
    { sourceName: 'date', name: 'DATE_', type: 'DATE', maxLength: 10, scale: 0 },
  ],
  sample: [
    ['1', '2026-11-01'],
    ['2', null],
  ],
}

beforeEach(() => vi.resetAllMocks())

function renderReady() {
  const onImported = vi.fn()
  const onClose = vi.fn()
  render(<ImportDialog state={{ kind: 'ready', preview }} onClose={onClose} onImported={onImported} />)
  return { onImported, onClose }
}

describe('ImportDialog', () => {
  it('shows what was read from the file', () => {
    renderReady()
    expect(screen.getByText('MS949 · 쉼표 구분 · 1,234행')).toBeInTheDocument()
    expect(screen.getByLabelText('테이블 이름')).toHaveValue('주문')
    expect(screen.getByLabelText('date 컬럼 이름')).toHaveValue('DATE_')
    expect(screen.getByLabelText('date 타입')).toHaveValue('DATE')
    expect(screen.getByText('가져오면 바로 저장(커밋)됩니다')).toBeInTheDocument()
    expect(screen.getAllByText('NULL')).toHaveLength(1)
  })

  it('imports with the edited names and types', async () => {
    vi.mocked(api.importCsv).mockResolvedValue({ tableName: 'ORDERS', rowCount: 1234 })
    const { onImported } = renderReady()
    const table = screen.getByLabelText('테이블 이름')
    await userEvent.clear(table)
    await userEvent.type(table, 'orders')
    await userEvent.selectOptions(screen.getByLabelText('id 타입'), 'TEXT')
    await userEvent.click(screen.getByRole('button', { name: '가져오기' }))
    expect(api.importCsv).toHaveBeenCalledWith('abc', {
      tableName: 'orders',
      columns: [
        { name: 'ID', type: 'TEXT' },
        { name: 'DATE_', type: 'DATE' },
      ],
    })
    expect(onImported).toHaveBeenCalledWith({ tableName: 'ORDERS', rowCount: 1234 })
  })

  it('keeps the dialog open with the error', async () => {
    vi.mocked(api.importCsv).mockRejectedValue(new Error('2행 ID 열의 값 \'x\'를 정수로 바꿀 수 없습니다'))
    const { onImported, onClose } = renderReady()
    await userEvent.click(screen.getByRole('button', { name: '가져오기' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('정수로 바꿀 수 없습니다')
    expect(onImported).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()
  })

  it('cancel deletes the upload and closes', async () => {
    vi.mocked(api.cancelImport).mockResolvedValue(undefined)
    const { onClose } = renderReady()
    await userEvent.click(screen.getByRole('button', { name: '취소' }))
    expect(api.cancelImport).toHaveBeenCalledWith('abc')
    expect(onClose).toHaveBeenCalled()
  })

  it('shows reading progress and read errors', () => {
    const { rerender } = render(
      <ImportDialog state={{ kind: 'loading', fileName: 'a.csv' }} onClose={() => {}} onImported={() => {}} />,
    )
    expect(screen.getByText('a.csv 읽는 중…')).toBeInTheDocument()
    rerender(
      <ImportDialog
        state={{ kind: 'failed', fileName: 'a.csv', message: 'CSV 파일이 비어 있습니다' }}
        onClose={() => {}}
        onImported={() => {}}
      />,
    )
    expect(screen.getByRole('alert')).toHaveTextContent('CSV 파일이 비어 있습니다')
  })
})
