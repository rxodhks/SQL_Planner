package dev.sqlvisual.api;

import dev.sqlvisual.engine.SqlEngine;
import dev.sqlvisual.engine.SqlEngineException;

/**
 * 데이터를 나눠 계산하기. 전체 데이터로 계산하면 정해 둔 시간을 넘길 때, 화면은 첫 테이블을 SIZE행씩 나눈
 * index번째 구간으로 다시 묻는다. 한 요청 동안 FROM의 첫 테이블이 그 구간으로 바뀐다(다른 테이블은 그대로).
 */
final class Chunk implements AutoCloseable {

    /** 한 구간의 행 수 */
    static final int SIZE = 1000;
    /** 전체 행 수를 세는 시간 제한(초) */
    static final int COUNT_TIMEOUT_SECONDS = 30;

    /** 표본 응답에 붙이는 구간 정보. total은 첫 테이블 전체 행 수(세지 못했으면 null). */
    public record Info(int index, int size, Long total) {
    }

    private record Scope(SqlEngine engine, int index) {
    }

    private static final ThreadLocal<Scope> CURRENT = new ThreadLocal<>();
    private static final Chunk NONE = new Chunk(false);

    private final boolean opened;

    private Chunk(boolean opened) {
        this.opened = opened;
    }

    /** index가 null이면 나누지 않는다. try-with-resources로 쓴다. */
    static Chunk open(SqlEngine engine, Integer index) {
        if (index == null) {
            return NONE;
        }
        if (index < 0 || index > 10_000_000) {
            throw new SqlEngineException("구간 번호가 올바르지 않습니다");
        }
        CURRENT.set(new Scope(engine, index));
        return new Chunk(true);
    }

    static boolean active() {
        return CURRENT.get() != null;
    }

    static int index() {
        Scope s = CURRENT.get();
        return s == null ? 0 : s.index();
    }

    /** 첫 테이블 자리(따옴표 친 테이블 이름이나 괄호로 감싼 서브쿼리)를 지금 구간으로 바꾼다. */
    static String slice(String source) {
        Scope s = CURRENT.get();
        return s == null ? source : s.engine().sliceRows(source, (long) s.index() * SIZE, SIZE);
    }

    @Override
    public void close() {
        if (opened) {
            CURRENT.remove();
        }
    }
}
