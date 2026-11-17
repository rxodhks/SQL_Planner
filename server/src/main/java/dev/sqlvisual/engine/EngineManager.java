package dev.sqlvisual.engine;

import jakarta.annotation.PreDestroy;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.file.Files;
import java.nio.file.Path;

/** 지금 쓰는 엔진 하나를 들고 있다. 켜지면 내장 H2에 연결한다. */
@Component
public class EngineManager {

    private static final String MISSING_ORACLE_FIELDS =
            "오라클 접속 정보(호스트, 포트, 서비스 이름, 사용자 이름)를 모두 입력하세요";

    private final Path h2Dir;
    private final Path duckDbFile;
    private SqlEngine current;
    private String oracleLabel;

    @Autowired
    public EngineManager(@Value("${sqlplanner.data-dir:${user.home}/.sql-planner}") String dataDir) {
        this(Path.of(dataDir));
    }

    public EngineManager(Path dataDir) {
        this.h2Dir = dataDir.resolve("h2").toAbsolutePath();
        this.duckDbFile = dataDir.resolve("duckdb").resolve("planner.duckdb").toAbsolutePath();
        try {
            Files.createDirectories(h2Dir);
            Files.createDirectories(duckDbFile.getParent());
        } catch (IOException e) {
            throw new UncheckedIOException("데이터 폴더를 만들 수 없습니다: " + dataDir, e);
        }
        H2Engine h2 = new H2Engine(h2Dir);
        h2.connect(null);
        current = h2;
    }

    public synchronized SqlEngine current() {
        return current;
    }

    public synchronized void connect(ConnectRequest req) {
        if (req == null || req.engine() == null) {
            throw new SqlEngineException("엔진을 선택하세요");
        }
        switch (req.engine()) {
            case H2 -> replaceBuiltin(new H2Engine(h2Dir));
            case DUCKDB -> replaceBuiltin(new DuckDbEngine(duckDbFile));
            case ORACLE -> connectOracle(req);
        }
    }

    public synchronized void disconnect() {
        current.disconnect();
    }

    /** 내장 엔진은 데이터 폴더 경로, 오라클은 user@host:port/service. 연결이 없으면 null. */
    public synchronized String label() {
        if (!current.isConnected()) {
            return null;
        }
        return switch (current.kind()) {
            case H2 -> h2Dir.toString();
            case DUCKDB -> duckDbFile.getParent().toString();
            case ORACLE -> oracleLabel;
        };
    }

    @PreDestroy
    public synchronized void close() {
        current.disconnect();
    }

    private void replaceBuiltin(SqlEngine next) {
        // 같은 파일을 두 번 열지 않도록 이전 연결을 먼저 끊는다(커밋 안 된 변경은 롤백된다).
        current.disconnect();
        next.connect(null);
        current = next;
        oracleLabel = null;
    }

    private void connectOracle(ConnectRequest req) {
        if (blank(req.host()) || req.port() == null || blank(req.serviceName()) || blank(req.username())) {
            throw new SqlEngineException(MISSING_ORACLE_FIELDS);
        }
        ConnectionInfo info = new ConnectionInfo(req.host().strip(), req.port(), req.serviceName().strip(),
                req.username().strip(), req.password() == null ? "" : req.password());
        OracleEngine next = new OracleEngine();
        next.connect(info); // 실패하면 예외가 나고 지금 엔진은 그대로 남는다.
        current.disconnect();
        current = next;
        oracleLabel = "%s@%s:%d/%s".formatted(info.username(), info.host(), info.port(), info.serviceName());
    }

    private static boolean blank(String s) {
        return s == null || s.isBlank();
    }
}
