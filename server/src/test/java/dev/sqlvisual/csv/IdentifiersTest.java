package dev.sqlvisual.csv;

import org.junit.jupiter.api.Test;

import java.util.HashSet;

import static org.assertj.core.api.Assertions.assertThat;

class IdentifiersTest {

    @Test
    void tableNameFromFileName() {
        assertThat(Identifiers.tableName("2026 orders (final).csv")).isEqualTo("T_2026_ORDERS_FINAL");
        assertThat(Identifiers.tableName("고객 목록.CSV")).isEqualTo("고객_목록");
        assertThat(Identifiers.tableName("user.csv")).isEqualTo("USER_");
        assertThat(Identifiers.tableName(".csv")).isEqualTo("IMPORTED");
    }

    @Test
    void longNamesAreCutTo30Characters() {
        String name = Identifiers.of("a".repeat(50), 0, new HashSet<>());
        assertThat(name).hasSize(30);
    }
}
