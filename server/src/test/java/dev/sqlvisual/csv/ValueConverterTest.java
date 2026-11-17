package dev.sqlvisual.csv;

import org.junit.jupiter.api.Test;

import java.math.BigDecimal;
import java.time.LocalDate;
import java.time.LocalDateTime;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

class ValueConverterTest {

    @Test
    void convertsEachType() {
        assertThat(ValueConverter.convert("-42", ColumnType.INTEGER)).isEqualTo(-42L);
        assertThat(ValueConverter.convert("1,234.50", ColumnType.DECIMAL)).isEqualTo(new BigDecimal("1234.50"));
        assertThat(ValueConverter.convert("2026.11.01", ColumnType.DATE)).isEqualTo(LocalDate.of(2026, 11, 1));
        assertThat(ValueConverter.convert("2026/11/01 09:05", ColumnType.TIMESTAMP))
                .isEqualTo(LocalDateTime.of(2026, 11, 1, 9, 5));
        assertThat(ValueConverter.convert(" text ", ColumnType.TEXT)).isEqualTo(" text ");
        assertThat(ValueConverter.convert(null, ColumnType.INTEGER)).isNull();
    }

    @Test
    void rejectsValuesThatDoNotFit() {
        assertThatThrownBy(() -> ValueConverter.convert("abc", ColumnType.INTEGER))
                .isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> ValueConverter.convert("2026-13-40", ColumnType.DATE))
                .isInstanceOf(IllegalArgumentException.class);
    }

    @Test
    void typeLabelsAreKorean() {
        assertThat(ColumnType.INTEGER.label()).isEqualTo("정수");
        assertThat(ColumnType.DECIMAL.label()).isEqualTo("소수");
        assertThat(ColumnType.DATE.label()).isEqualTo("날짜");
        assertThat(ColumnType.TIMESTAMP.label()).isEqualTo("날짜시간");
        assertThat(ColumnType.TEXT.label()).isEqualTo("문자");
    }
}
