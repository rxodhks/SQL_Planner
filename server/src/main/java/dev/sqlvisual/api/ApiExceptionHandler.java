package dev.sqlvisual.api;

import dev.sqlvisual.engine.SqlEngineException;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.http.converter.HttpMessageNotReadableException;
import org.springframework.web.ErrorResponse;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.RestControllerAdvice;
import org.springframework.web.multipart.MaxUploadSizeExceededException;

import java.util.Map;

/** 오류를 {"error": "..."} 형태로 바꾼다. DB 메시지는 그대로 전달한다. */
@RestControllerAdvice
public class ApiExceptionHandler {

    private static final Logger log = LoggerFactory.getLogger(ApiExceptionHandler.class);

    /** 오류 전까지 DBMS_OUTPUT으로 출력한 줄이 있으면 output에 함께 담는다. */
    @ExceptionHandler(SqlEngineException.class)
    public ResponseEntity<Map<String, Object>> engineError(SqlEngineException e) {
        if (e.output() != null && !e.output().isEmpty()) {
            return ResponseEntity.badRequest().body(Map.of("error", e.getMessage(), "output", e.output()));
        }
        if (e instanceof dev.sqlvisual.engine.SqlTimeoutException) {
            return ResponseEntity.badRequest().body(Map.of("error", e.getMessage(), "timeout", true));
        }
        return ResponseEntity.badRequest().body(Map.of("error", e.getMessage()));
    }

    @ExceptionHandler(HttpMessageNotReadableException.class)
    public ResponseEntity<Map<String, String>> unreadable(HttpMessageNotReadableException e) {
        return ResponseEntity.badRequest().body(Map.of("error", "요청 형식이 올바르지 않습니다"));
    }

    @ExceptionHandler(MaxUploadSizeExceededException.class)
    public ResponseEntity<Map<String, String>> tooLarge(MaxUploadSizeExceededException e) {
        return ResponseEntity.badRequest().body(Map.of("error", "파일이 너무 큽니다 (최대 500MB)"));
    }

    @ExceptionHandler(Exception.class)
    public ResponseEntity<Map<String, String>> unexpected(Exception e) {
        if (e instanceof ErrorResponse spring) {
            return ResponseEntity.status(spring.getStatusCode()).body(Map.of("error", e.getMessage()));
        }
        log.error("Unexpected error", e);
        return ResponseEntity.status(HttpStatus.INTERNAL_SERVER_ERROR)
                .body(Map.of("error", "서버 오류가 발생했습니다"));
    }
}
