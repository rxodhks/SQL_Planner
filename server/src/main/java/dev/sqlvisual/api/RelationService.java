package dev.sqlvisual.api;

import com.fasterxml.jackson.databind.ObjectMapper;
import dev.sqlvisual.engine.EngineManager;
import dev.sqlvisual.engine.Relation;
import dev.sqlvisual.engine.RelationInference;
import dev.sqlvisual.engine.SqlEngine;
import dev.sqlvisual.engine.SqlEngineException;
import dev.sqlvisual.engine.TableInfo;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;

import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;

/** 외래 키 + 추정 + 직접 추가한 관계를 합친다. 직접 추가·숨긴 관계는 엔진별로 파일에 저장한다. */
@Service
public class RelationService {

    /** 엔진 하나(scope)에 저장하는 내용. */
    public static class Saved {
        public List<Relation.Endpoint[]> manual = new ArrayList<>();
        public Set<String> hidden = new HashSet<>();
    }

    private final Path file;
    private final EngineManager manager;
    private final ObjectMapper json = new ObjectMapper();
    private final Map<String, Saved> saved;

    @Autowired
    public RelationService(@Value("${sqlplanner.data-dir:${user.home}/.sql-planner}") String dataDir,
                           EngineManager manager) {
        this.file = Path.of(dataDir).resolve("relations.json").toAbsolutePath();
        this.manager = manager;
        this.saved = load();
    }

    public synchronized List<Relation> list() {
        SqlEngine engine = manager.current();
        if (!engine.isConnected()) {
            return List.of();
        }
        Saved s = scope();
        List<TableInfo> tables = engine.listTables();
        List<Relation> declared = engine.declaredRelations();
        Map<String, Relation> byId = new LinkedHashMap<>();
        declared.forEach(r -> byId.put(r.id(), r));
        for (Relation.Endpoint[] m : s.manual) {
            Relation r = Relation.of(m[0], m[1], Relation.Kind.MANUAL, null);
            if (exists(tables, m[0]) && exists(tables, m[1])) {
                byId.putIfAbsent(r.id(), r);
            }
        }
        Set<String> skip = new HashSet<>(byId.keySet());
        skip.addAll(s.hidden);
        RelationInference.infer(engine, tables, skip).forEach(r -> byId.putIfAbsent(r.id(), r));
        return new ArrayList<>(byId.values());
    }

    public synchronized Relation add(Relation.Endpoint from, Relation.Endpoint to) {
        if (from == null || to == null) {
            throw new SqlEngineException("관계의 양쪽 컬럼을 고르세요");
        }
        List<TableInfo> tables = manager.current().listTables();
        for (Relation.Endpoint e : List.of(from, to)) {
            if (!exists(tables, e)) {
                throw new SqlEngineException(e + " 컬럼이 없습니다");
            }
        }
        if (from.table().equals(to.table()) && from.column().equals(to.column())) {
            throw new SqlEngineException("같은 컬럼끼리는 관계를 만들 수 없습니다");
        }
        Saved s = scope();
        Relation r = Relation.of(from, to, Relation.Kind.MANUAL, null);
        s.hidden.remove(r.id());
        if (s.manual.stream().noneMatch(m -> Relation.idOf(m[0], m[1]).equals(r.id()))) {
            s.manual.add(new Relation.Endpoint[]{from, to});
        }
        save();
        return r;
    }

    public synchronized void remove(String id) {
        SqlEngine engine = manager.current();
        if (engine.declaredRelations().stream().anyMatch(r -> r.id().equals(id))) {
            throw new SqlEngineException("DB에 정의된 외래 키는 여기서 지울 수 없습니다");
        }
        Saved s = scope();
        boolean wasManual = s.manual.removeIf(m -> Relation.idOf(m[0], m[1]).equals(id));
        if (!wasManual) {
            s.hidden.add(id);
        }
        save();
    }

    private Saved scope() {
        String key = manager.current().kind() + "|" + manager.label();
        return saved.computeIfAbsent(key, k -> new Saved());
    }

    private static boolean exists(List<TableInfo> tables, Relation.Endpoint e) {
        return tables.stream().anyMatch(t -> t.name().equals(e.table())
                && t.columns().stream().anyMatch(c -> c.name().equals(e.column())));
    }

    private Map<String, Saved> load() {
        if (!Files.exists(file)) {
            return new LinkedHashMap<>();
        }
        try {
            return json.readValue(file.toFile(),
                    json.getTypeFactory().constructMapType(LinkedHashMap.class, String.class, Saved.class));
        } catch (IOException e) {
            return new LinkedHashMap<>(); // 깨진 파일은 무시하고 새로 시작한다.
        }
    }

    private void save() {
        try {
            Files.createDirectories(file.getParent());
            json.writerWithDefaultPrettyPrinter().writeValue(file.toFile(), saved);
        } catch (IOException e) {
            throw new UncheckedIOException("관계 설정을 저장할 수 없습니다: " + file, e);
        }
    }
}
