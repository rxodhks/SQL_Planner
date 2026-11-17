import { useDefaultLayout, type LayoutStorage } from 'react-resizable-panels'

/**
 * 영역 크기를 브라우저에 기억한다. 저장소를 쓸 수 없는 환경(일부 미리보기 창 등)에서는
 * 오류 없이 기억만 하지 않는다.
 */
const safeStorage: LayoutStorage = {
  getItem(key) {
    try {
      return window.localStorage.getItem(key)
    } catch {
      return null
    }
  },
  setItem(key, value) {
    try {
      window.localStorage.setItem(key, value)
    } catch {
      // 기억하지 못해도 크기 조절은 그대로 된다.
    }
  },
}

/** 사용자가 직접 바꾼 크기만 저장한다(창 크기 변화는 저장하지 않음). */
export function useSavedLayout(id: string) {
  const { defaultLayout, onLayoutChanged } = useDefaultLayout({ id, storage: safeStorage, onlySaveAfterUserInteractions: true })
  return { defaultLayout, onLayoutChanged }
}
