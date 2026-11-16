export default function App() {
  return (
    <div className="app">
      <header className="header">
        <div className="brand">SQL Planner</div>
      </header>

      <div className="body">
        <nav className="stripe" aria-label="도구 창" />

        <section className="side" aria-label="테이블">
          <h2 className="panel-title">테이블</h2>
          <p className="placeholder">이후 단계에서 추가됩니다</p>
        </section>

        <main className="center">
          <section className="editor-panel" aria-label="SQL 입력" />
          <section className="canvas-panel" aria-label="변화">
            <h2 className="panel-title">변화</h2>
            <p className="placeholder">이후 단계에서 추가됩니다</p>
          </section>
          <section className="result-panel" aria-label="결과" />
        </main>

        <section className="relations" aria-label="관계도">
          <h2 className="panel-title">관계도</h2>
          <p className="placeholder">이후 단계에서 추가됩니다</p>
        </section>
      </div>

      <footer className="statusbar" />
    </div>
  )
}
