package dev.sqlvisual.csv;

import java.math.BigDecimal;
import java.time.DateTimeException;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.LocalTime;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** CSV 글자 값을 타입에 맞는 자바 값으로 바꾸고, 어떤 타입에 맞는지 판단한다. */
public final class ValueConverter {

    static final Pattern INTEGER = Pattern.compile("-?\\d{1,18}");
    static final Pattern NUMBER = Pattern.compile("-?(?:\\d{1,3}(?:,\\d{3})+|\\d+)?(?:\\.(\\d+))?");
    private static final Pattern DATE = Pattern.compile("(\\d{4})[-/.](\\d{1,2})[-/.](\\d{1,2})");
    private static final Pattern DATETIME = Pattern.compile(
            "(\\d{4})[-/.](\\d{1,2})[-/.](\\d{1,2})[ T](\\d{1,2}):(\\d{2})(?::(\\d{2})(?:\\.(\\d{1,9}))?)?");

    private ValueConverter() {
    }

    /** 빈 값은 null. 바꿀 수 없으면 IllegalArgumentException. */
    public static Object convert(String raw, ColumnType type) {
        if (raw == null || raw.isBlank()) {
            return null;
        }
        String v = raw.strip();
        return switch (type) {
            case INTEGER -> {
                if (!INTEGER.matcher(v).matches()) {
                    throw new IllegalArgumentException(raw);
                }
                yield Long.parseLong(v);
            }
            case DECIMAL -> {
                if (!isNumber(v)) {
                    throw new IllegalArgumentException(raw);
                }
                yield new BigDecimal(v.replace(",", ""));
            }
            case DATE -> {
                LocalDate d = parseDate(v);
                if (d == null) {
                    throw new IllegalArgumentException(raw);
                }
                yield d;
            }
            case TIMESTAMP -> {
                LocalDateTime t = parseDateTime(v);
                if (t == null) {
                    LocalDate d = parseDate(v);
                    if (d == null) {
                        throw new IllegalArgumentException(raw);
                    }
                    t = d.atStartOfDay();
                }
                yield t;
            }
            case TEXT -> raw;
        };
    }

    static boolean isNumber(String v) {
        return v.chars().anyMatch(Character::isDigit) && NUMBER.matcher(v).matches();
    }

    /** 소수점 아래 자릿수. 숫자가 아니면 0. */
    static int scaleOf(String v) {
        Matcher m = NUMBER.matcher(v);
        return m.matches() && m.group(1) != null ? m.group(1).length() : 0;
    }

    static LocalDate parseDate(String v) {
        Matcher m = DATE.matcher(v);
        if (!m.matches()) {
            return null;
        }
        try {
            return LocalDate.of(Integer.parseInt(m.group(1)), Integer.parseInt(m.group(2)), Integer.parseInt(m.group(3)));
        } catch (DateTimeException e) {
            return null;
        }
    }

    static LocalDateTime parseDateTime(String v) {
        Matcher m = DATETIME.matcher(v);
        if (!m.matches()) {
            return null;
        }
        try {
            LocalDate d = LocalDate.of(Integer.parseInt(m.group(1)), Integer.parseInt(m.group(2)), Integer.parseInt(m.group(3)));
            int sec = m.group(6) == null ? 0 : Integer.parseInt(m.group(6));
            int nano = m.group(7) == null ? 0 : Integer.parseInt((m.group(7) + "000000000").substring(0, 9));
            return LocalDateTime.of(d, LocalTime.of(Integer.parseInt(m.group(4)), Integer.parseInt(m.group(5)), sec, nano));
        } catch (DateTimeException e) {
            return null;
        }
    }
}
