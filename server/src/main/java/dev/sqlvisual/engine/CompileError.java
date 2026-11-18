package dev.sqlvisual.engine;

/** 오라클 컴파일 오류 한 줄(ALL_ERRORS). line·position은 프로그램 소스 기준. attribute는 ERROR 또는 WARNING. */
public record CompileError(int line, int position, String text, String attribute) {
}
