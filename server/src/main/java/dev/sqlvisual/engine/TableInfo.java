package dev.sqlvisual.engine;

import java.util.List;

/** 테이블 이름과 컬럼(이름, 타입). */
public record TableInfo(String name, List<Column> columns) {

    public record Column(String name, String type) {
    }
}
