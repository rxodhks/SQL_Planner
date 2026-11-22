import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as api from '../api'
import { connectedGroups } from '../graph'
import RelationPanel, { edgeState } from './RelationPanel'

vi.mock('../api')

beforeEach(() => vi.resetAllMocks())

const tables: api.TableInfo[] = [
  { name: 'CUSTOMERS', columns: [{ name: 'CUSTOMER_ID', type: 'VARCHAR2(10)' }] },
  { name: 'ORDERS', columns: [{ name: 'ORDER_ID', type: 'NUMBER' }, { name: 'CUSTOMER_ID', type: 'VARCHAR2(10)' }] },
  { name: 'HOLIDAYS', columns: [{ name: 'DAY', type: 'DATE' }] },
]
const relations: api.Relation[] = [
  {
    id: 'ORDERS.CUSTOMER_ID->CUSTOMERS.CUSTOMER_ID',
    from: { table: 'ORDERS', column: 'CUSTOMER_ID' },
    to: { table: 'CUSTOMERS', column: 'CUSTOMER_ID' },
    kind: 'INFERRED',
    matchRate: 0.96,
  },
]
const groups = connectedGroups(tables.map((t) => t.name), relations)

function renderPanel(selected: string | null = null) {
  const onSelect = vi.fn()
  const onChanged = vi.fn()
  render(
    <RelationPanel
      tables={tables}
      relations={relations}
      groups={groups}
      selected={selected}
      onSelect={onSelect}
      onChanged={onChanged}
    />,
  )
  return { onSelect, onChanged }
}

describe('RelationPanel', () => {
  it('asks for at least two tables', () => {
    render(
      <RelationPanel tables={[tables[0]]} relations={[]} groups={connectedGroups(['CUSTOMERS'], [])} selected={null} onSelect={() => {}} onChanged={() => {}} />,
    )
    expect(screen.getByText('관계를 찾을 테이블이 2개 이상 필요합니다')).toBeInTheDocument()
  })

  it('draws every table as an ERD box with its related columns and lists relations with their kind', async () => {
    renderPanel()
    const diagram = screen.getByRole('group', { name: '관계도 그림' })
    for (const t of ['CUSTOMERS', 'ORDERS', 'HOLIDAYS']) expect(await within(diagram).findByText(t)).toBeInTheDocument()
    const orders = within(diagram).getByText('ORDERS').closest('.table-node') as HTMLElement
    expect(within(orders).getByText('CUSTOMER_ID').closest('.erd-row')).toHaveClass('fk')
    expect(within(orders).queryByText('ORDER_ID')).not.toBeInTheDocument()
    expect(within(orders).getByRole('button', { name: 'ORDERS 컬럼 1개 더 보기' })).toBeInTheDocument()
    const customers = within(diagram).getByText('CUSTOMERS').closest('.table-node') as HTMLElement
    expect(within(customers).getByText('CUSTOMER_ID').closest('.erd-row')).toHaveClass('key')
    const list = screen.getByRole('list', { name: '관계 목록' })
    expect(within(list).getByRole('button', { name: /ORDERS\.CUSTOMER_ID → CUSTOMERS\.CUSTOMER_ID/ })).toHaveTextContent('추정 96%')
  })

  it('draws each relation as a right-angled line with a crow foot on the child side', async () => {
    renderPanel()
    const diagram = screen.getByRole('group', { name: '관계도 그림' })
    await within(diagram).findByText('ORDERS')
    const line = await waitFor(() => {
      const el = diagram.querySelector('[data-relation="ORDERS.CUSTOMER_ID->CUSTOMERS.CUSTOMER_ID"]')
      if (!el) throw new Error('선이 아직 없음')
      return el
    })
    expect(line.querySelector('.erd-line')?.getAttribute('d')).toMatch(/^M [\d.-]+ [\d.-]+( L [\d.-]+ [\d.-]+)+/)
    expect(line.querySelector('.erd-foot')).not.toBeNull()
    expect(line.querySelector('.erd-one')).not.toBeNull()
  })

  it('opens a folded box to show every column and folds it back', async () => {
    renderPanel()
    const diagram = screen.getByRole('group', { name: '관계도 그림' })
    await userEvent.click(await within(diagram).findByRole('button', { name: 'ORDERS 컬럼 1개 더 보기' }))
    // 새 배치가 오면 관계도를 새로 그리므로 상자는 매번 다시 찾는다.
    const orders = () => within(diagram).getByText('ORDERS').closest('.table-node') as HTMLElement
    await waitFor(() => expect(within(orders()).getByText('ORDER_ID')).toBeInTheDocument())
    await userEvent.click(within(orders()).getByRole('button', { name: 'ORDERS 관계 컬럼만 보기' }))
    await waitFor(() => expect(within(orders()).queryByText('ORDER_ID')).not.toBeInTheDocument())
  })

  it('a selected table shows only its own group in the diagram', async () => {
    const props = { tables, relations, groups, onSelect: () => {}, onChanged: () => {} }
    const { rerender } = render(<RelationPanel {...props} selected="ORDERS" />)
    const diagram = screen.getByRole('group', { name: '관계도 그림' })
    expect((await within(diagram).findByText('ORDERS')).closest('.table-node')).toHaveClass('selected')
    expect(within(diagram).getByText('CUSTOMERS').closest('.table-node')).toHaveClass('linked')
    expect(within(diagram).queryByText('HOLIDAYS')).not.toBeInTheDocument()
    rerender(<RelationPanel {...props} selected="HOLIDAYS" />)
    expect((await within(diagram).findByText('HOLIDAYS')).closest('.table-node')).toHaveClass('selected')
    await waitFor(() => expect(within(diagram).queryByText('ORDERS')).not.toBeInTheDocument())
    expect(within(diagram).queryByText('CUSTOMERS')).not.toBeInTheDocument()
  })

  it('places the view for the new layout after switching to a group, not the old one', async () => {
    const viewportOf = () => {
      const el = screen.getByRole('group', { name: '관계도 그림' }).querySelector('.react-flow__viewport') as HTMLElement
      return el.style.transform
    }
    const props = { tables, relations, groups, onSelect: () => {}, onChanged: () => {} }
    // 처음부터 ORDERS를 고른 채 그렸을 때의 위치
    const fresh = render(<RelationPanel {...props} selected="ORDERS" />)
    await waitFor(() => expect(screen.getByRole('group', { name: '관계도 그림' }).querySelector('[data-relation]')).not.toBeNull())
    const expected = viewportOf()
    fresh.unmount()

    // 전체를 그린 뒤 ORDERS로 바꿔도 같은 위치여야 한다
    const { rerender } = render(<RelationPanel {...props} selected={null} />)
    const diagram = screen.getByRole('group', { name: '관계도 그림' })
    await within(diagram).findByText('HOLIDAYS')
    rerender(<RelationPanel {...props} selected="ORDERS" />)
    await waitFor(() => expect(within(diagram).queryByText('HOLIDAYS')).not.toBeInTheDocument())
    await waitFor(() => expect(viewportOf()).toBe(expected))
  })

  it('a selected table lists only the relations inside its group', async () => {
    const two = [...tables, { name: 'STAFF', columns: [{ name: 'DAY', type: 'DATE' }] }]
    const more: api.Relation[] = [
      ...relations,
      {
        id: 'STAFF.DAY->HOLIDAYS.DAY',
        from: { table: 'STAFF', column: 'DAY' },
        to: { table: 'HOLIDAYS', column: 'DAY' },
        kind: 'INFERRED',
        matchRate: 0.8,
      },
    ]
    const props = { tables: two, relations: more, groups: connectedGroups(two.map((t) => t.name), more), onSelect: () => {}, onChanged: () => {} }
    const { rerender } = render(<RelationPanel {...props} selected={null} />)
    const list = screen.getByRole('list', { name: '관계 목록' })
    expect(within(list).getAllByRole('button')).toHaveLength(2)

    rerender(<RelationPanel {...props} selected="ORDERS" />)
    expect(within(list).getAllByRole('button')).toHaveLength(1)
    expect(within(list).getByRole('button', { name: /ORDERS\.CUSTOMER_ID → CUSTOMERS\.CUSTOMER_ID/ })).toBeInTheDocument()
    expect(screen.getByText('ORDERS이(가) 속한 묶음의 관계 1개 · 전체 2개')).toBeInTheDocument()

    rerender(<RelationPanel {...props} selected="HOLIDAYS" />)
    expect(within(list).getAllByRole('button')).toHaveLength(1)
    expect(within(list).getByRole('button', { name: /STAFF\.DAY → HOLIDAYS\.DAY/ })).toBeInTheDocument()
  })

  it('says so when the selected table has no relation in its group', () => {
    renderPanel('HOLIDAYS')
    const list = screen.getByRole('list', { name: '관계 목록' })
    expect(within(list).queryAllByRole('button')).toHaveLength(0)
    expect(within(list).getByText('HOLIDAYS은(는) 다른 테이블과 이어진 관계가 없습니다')).toBeInTheDocument()
  })

  it('shows the diagram large and closes it with Escape', async () => {
    renderPanel()
    await userEvent.click(screen.getByRole('button', { name: '관계도 크게 보기' }))
    const dialog = screen.getByRole('dialog', { name: '관계도 크게 보기' })
    expect(await within(dialog).findByText('ORDERS')).toBeInTheDocument()
    await userEvent.keyboard('{Escape}')
    expect(screen.queryByRole('dialog', { name: '관계도 크게 보기' })).not.toBeInTheDocument()
  })

  it('choosing a relation explains it and spotlights it in the diagram', async () => {
    renderPanel()
    expect(screen.getByText('관계를 누르면 관계도에서 그 선과 두 테이블을 보여 줍니다')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: /ORDERS\.CUSTOMER_ID → CUSTOMERS\.CUSTOMER_ID/ }))
    expect(
      screen.getByText('ORDERS.CUSTOMER_ID 값의 96%가 CUSTOMERS.CUSTOMER_ID에 있어서 이어진 것으로 추정했습니다'),
    ).toBeInTheDocument()
    const diagram = screen.getByRole('group', { name: '관계도 그림' })
    expect((await within(diagram).findByText('ORDERS')).closest('.table-node')).toHaveClass('linked')
    expect(within(diagram).getByText('CUSTOMERS').closest('.table-node')).toHaveClass('linked')
    await waitFor(() => expect(within(diagram).queryByText('HOLIDAYS')).not.toBeInTheDocument())
  })

  it('explains declared and manual relations too', async () => {
    const extra: api.Relation[] = [
      { ...relations[0], id: 'a', kind: 'DECLARED', matchRate: null },
      { ...relations[0], id: 'b', from: { table: 'HOLIDAYS', column: 'DAY' }, kind: 'MANUAL', matchRate: null },
    ]
    render(
      <RelationPanel tables={tables} relations={extra} groups={groups} selected={null} onSelect={() => {}} onChanged={() => {}} />,
    )
    const [fk, manual] = screen.getAllByRole('button', { name: /→/ })
    await userEvent.click(fk)
    expect(screen.getByText('DB에 외래 키로 정의된 관계입니다. 여기서는 지울 수 없습니다')).toBeInTheDocument()
    await userEvent.click(manual)
    expect(screen.getByText('직접 추가한 관계입니다')).toBeInTheDocument()
  })

  it('writes a JOIN for the chosen relation into the editor', async () => {
    const onWriteJoin = vi.fn()
    render(
      <RelationPanel
        tables={tables}
        relations={relations}
        groups={groups}
        selected={null}
        onSelect={() => {}}
        onChanged={() => {}}
        onWriteJoin={onWriteJoin}
      />,
    )
    await userEvent.click(screen.getByRole('button', { name: /ORDERS\.CUSTOMER_ID → CUSTOMERS\.CUSTOMER_ID/ }))
    await userEvent.click(screen.getByRole('button', { name: '이 관계로 JOIN 쓰기' }))
    expect(onWriteJoin).toHaveBeenCalledWith(
      'SELECT *\nFROM ORDERS o\nLEFT JOIN CUSTOMERS c ON o.CUSTOMER_ID = c.CUSTOMER_ID',
    )
  })

  it('lets go of the chosen relation when another table is selected', async () => {
    const props = { tables, relations, groups, onSelect: () => {}, onChanged: () => {} }
    const { rerender } = render(<RelationPanel {...props} selected={null} />)
    await userEvent.click(screen.getByRole('button', { name: /ORDERS\.CUSTOMER_ID → CUSTOMERS\.CUSTOMER_ID/ }))
    expect(screen.getByRole('button', { name: '이 관계 지우기' })).toBeInTheDocument()
    rerender(<RelationPanel {...props} selected="ORDERS" />)
    expect(screen.queryByRole('button', { name: '이 관계 지우기' })).not.toBeInTheDocument()
  })

  it('removes an inferred relation after choosing it', async () => {
    vi.mocked(api.removeRelation).mockResolvedValue(undefined)
    const { onChanged } = renderPanel()
    await userEvent.click(screen.getByRole('button', { name: /ORDERS\.CUSTOMER_ID → CUSTOMERS\.CUSTOMER_ID/ }))
    await userEvent.click(screen.getByRole('button', { name: '이 관계 지우기' }))
    expect(api.removeRelation).toHaveBeenCalledWith('ORDERS.CUSTOMER_ID->CUSTOMERS.CUSTOMER_ID')
    expect(onChanged).toHaveBeenCalled()
  })

  it('adds a relation from chosen columns', async () => {
    vi.mocked(api.addRelation).mockResolvedValue(relations[0])
    const { onChanged } = renderPanel()
    await userEvent.click(screen.getByRole('button', { name: '관계 추가' }))
    await userEvent.selectOptions(screen.getByLabelText('참조하는 컬럼'), 'HOLIDAYS.DAY')
    await userEvent.selectOptions(screen.getByLabelText('참조되는 컬럼'), 'ORDERS.ORDER_ID')
    await userEvent.click(screen.getByRole('button', { name: '추가' }))
    expect(api.addRelation).toHaveBeenCalledWith({ table: 'HOLIDAYS', column: 'DAY' }, { table: 'ORDERS', column: 'ORDER_ID' })
    expect(onChanged).toHaveBeenCalled()
  })

  it('shows why a relation could not be added', async () => {
    vi.mocked(api.addRelation).mockRejectedValue(new Error('같은 컬럼끼리는 관계를 만들 수 없습니다'))
    renderPanel()
    await userEvent.click(screen.getByRole('button', { name: '관계 추가' }))
    await userEvent.click(screen.getByRole('button', { name: '추가' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('같은 컬럼끼리는')
  })
})

describe('edgeState', () => {
  const r = relations[0]
  it('is calm when no table is chosen', () => {
    expect(edgeState(r, null, new Set())).toBe('normal')
  })
  it('a chosen relation flows alone', () => {
    expect(edgeState(r, null, new Set(), r.id)).toBe('active')
    expect(edgeState(r, 'ORDERS', new Set(['ORDERS', 'CUSTOMERS']), 'other')).toBe('faded')
  })
  it('flows inside the chosen group and fades elsewhere', () => {
    expect(edgeState(r, 'ORDERS', new Set(['ORDERS', 'CUSTOMERS']))).toBe('active')
    expect(edgeState(r, 'HOLIDAYS', new Set(['HOLIDAYS']))).toBe('faded')
  })
})
