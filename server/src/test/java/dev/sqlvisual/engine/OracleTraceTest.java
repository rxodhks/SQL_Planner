package dev.sqlvisual.engine;

import org.junit.jupiter.api.Test;

import java.util.List;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

/** 오라클 SQL 트레이스 원본(10046)을 TKPROF와 같은 방식으로 모아 TKPROF 형식으로 보인다. */
class OracleTraceTest {

    private static final String TAG = "SQLP_PLAN_X1";

    /** 19c가 남기는 모양 그대로의 원본: 끄는 호출(#141), 재귀 SQL(dep=1, #142), 같은 번호를 다시 쓰는 다른 문장이 섞여 있다 */
    private static final List<String> TRACE = List.of(
            "Trace file /opt/oracle/diag/rdbms/free/FREE/trace/FREE_ora_77_SQLP_PLAN_X1.trc",
            "*** 2026-11-29T09:30:00.000000+09:00 (FREEPDB1(3))",
            "=====================",
            "PARSING IN CURSOR #142 len=40 dep=1 uid=0 oct=3 lid=0 tim=1 hv=9 ad='b' sqlid='rec'",
            "select obj# from obj$ where name = :1",
            "END OF STMT",
            "PARSE #142:c=500,e=900,p=1,cr=3,cu=0,mis=1,r=0,dep=1,og=4,plh=0,tim=1",
            "=====================",
            "PARSING IN CURSOR #140 len=96 dep=0 uid=84 oct=3 lid=84 tim=1 hv=1 ad='a' sqlid='abc'",
            "/* SQLP_PLAN_X1 */ SELECT e.ename, e.sal, d.loc, e.deptno",
            "  FROM emp e, dept d",
            " WHERE e.deptno = d.deptno",
            "END OF STMT",
            "PARSE #140:c=0,e=20131,p=0,cr=0,cu=0,mis=1,r=0,dep=0,og=1,plh=615168685,tim=2",
            "EXEC #140:c=0,e=48,p=0,cr=0,cu=0,mis=0,r=0,dep=0,og=1,plh=615168685,tim=3",
            "WAIT #140: nam='SQL*Net message to client' ela= 2 driver id=1413697536 #bytes=1 p3=0 obj#=-1 tim=4",
            "WAIT #140: nam='Disk file operations I/O' ela= 120 FileOperation=2 fileno=4 filetype=2 obj#=73 tim=5",
            "FETCH #140:c=10000,e=1200,p=0,cr=14,cu=0,mis=0,r=1,dep=0,og=1,plh=615168685,tim=6",
            "WAIT #140: nam='SQL*Net message from client' ela= 10600000 driver id=1413697536 #bytes=1 p3=0 obj#=-1 tim=7",
            "WAIT #140: nam='SQL*Net message to client' ela= 1 driver id=1413697536 #bytes=1 p3=0 obj#=-1 tim=8",
            "FETCH #140:c=0,e=300,p=0,cr=1,cu=0,mis=0,r=13,dep=0,og=1,plh=615168685,tim=9",
            "STAT #140 id=1 cnt=14 pid=0 pos=1 obj=0 op='HASH JOIN  (cr=15 pr=0 pw=0 str=1 time=0 us cost=7 size=336 card=14)'",
            "STAT #140 id=2 cnt=4 pid=1 pos=1 obj=73 op='TABLE ACCESS FULL DEPT (cr=7 pr=0 pw=0 str=1 time=3 us cost=3 size=44 card=4)'",
            "STAT #140 id=3 cnt=14 pid=1 pos=2 obj=74 op='TABLE ACCESS FULL EMP (cr=8 pr=0 pw=0 str=1 time=0 us cost=3 size=182 card=14)'",
            "WAIT #140: nam='SQL*Net message from client' ela= 4 driver id=1413697536 #bytes=1 p3=0 obj#=-1 tim=10",
            "CLOSE #140:c=0,e=3,dep=0,type=0,tim=11",
            "=====================",
            "PARSING IN CURSOR #140 len=40 dep=0 uid=84 oct=47 lid=84 tim=12 hv=2 ad='c' sqlid='dis'",
            "BEGIN DBMS_SESSION.SESSION_TRACE_DISABLE; END;",
            "END OF STMT",
            "PARSE #140:c=99,e=99,p=99,cr=99,cu=0,mis=1,r=0,dep=0,og=1,plh=0,tim=12",
            "EXEC #140:c=99,e=99,p=99,cr=99,cu=0,mis=0,r=1,dep=0,og=1,plh=0,tim=13");

    @Test
    void sumsTheTaggedStatementLikeTkprofAndPrintsItInTkprofLayout() {
        String report = OracleTrace.report(TRACE, TAG);
        String stars = "*".repeat(80);
        assertThat(report).isEqualTo(String.join("\n",
                stars,
                "",
                "SQL ID: abc Plan Hash: 615168685",
                "",
                "/* SQLP_PLAN_X1 */ SELECT e.ename, e.sal, d.loc, e.deptno",
                "  FROM emp e, dept d",
                " WHERE e.deptno = d.deptno",
                "",
                "call     count       cpu    elapsed       disk      query    current        rows",
                "------- ------  -------- ---------- ---------- ---------- ----------  ----------",
                "Parse        1      0.00       0.02          0          0          0           0",
                "Execute      1      0.00       0.00          0          0          0           0",
                "Fetch        2      0.01       0.00          0         15          0          14",
                "------- ------  -------- ---------- ---------- ---------- ----------  ----------",
                "total        4      0.01       0.02          0         15          0          14",
                "",
                "Misses in library cache during parse: 1",
                "Optimizer mode: ALL_ROWS",
                "Parsing user id: 84",
                "Number of plan statistics captured: 1",
                "",
                "Rows (1st) Rows (avg) Rows (max)  Row Source Operation",
                "---------- ---------- ----------  ---------------------------------------------------",
                "        14         14         14  HASH JOIN  (cr=15 pr=0 pw=0 time=0 us starts=1 cost=7 size=336 card=14)",
                "         4          4          4   TABLE ACCESS FULL DEPT (cr=7 pr=0 pw=0 time=3 us starts=1 cost=3 size=44 card=4)",
                "        14         14         14   TABLE ACCESS FULL EMP (cr=8 pr=0 pw=0 time=0 us starts=1 cost=3 size=182 card=14)",
                "",
                "",
                "Elapsed times include waiting on following events:",
                "  Event waited on                             Times   Max. Wait  Total Waited",
                "  ----------------------------------------   Waited  ----------  ------------",
                "  SQL*Net message to client                       2        0.00          0.00",
                "  Disk file operations I/O                        1        0.00          0.00",
                "  SQL*Net message from client                     2       10.60         10.60",
                stars));
    }

    @Test
    void executeMissesAndOtherOptimizerModesAreShownLikeTkprof() {
        List<String> trace = List.of(
                "PARSING IN CURSOR #7 len=30 dep=0 uid=101 oct=7 lid=101 tim=1 hv=1 ad='a' sqlid='d'",
                "/* SQLP_PLAN_X1 */ DELETE FROM t",
                "END OF STMT",
                "PARSE #7:c=1000,e=2000,p=0,cr=0,cu=0,mis=1,r=0,dep=0,og=2,plh=1,tim=2",
                "EXEC #7:c=4000,e=6000,p=2,cr=3,cu=9,mis=1,r=5,dep=0,og=2,plh=1,tim=3",
                "STAT #7 id=1 cnt=0 pid=0 pos=1 obj=0 op='DELETE  T (cr=3 pr=2 pw=0 str=1 time=5 us)'",
                "STAT #7 id=2 cnt=5 pid=1 pos=1 obj=9 op='TABLE ACCESS FULL T (cr=3 pr=2 pw=0 str=1 time=1 us cost=2 size=0 card=5)'");
        String report = OracleTrace.report(trace, TAG);
        assertThat(report).contains(
                "Execute      1      0.00       0.01          2          3          9           5",
                "Misses in library cache during parse: 1\nMisses in library cache during execute: 1\nOptimizer mode: FIRST_ROWS\nParsing user id: 101",
                "         0          0          0  DELETE  T (cr=3 pr=2 pw=0 time=5 us starts=1)\n         5          5          5   TABLE ACCESS FULL T");
        // 기다림이 없으면 기다림 칸은 없다
        assertThat(report).doesNotContain("Elapsed times include waiting");
    }

    @Test
    void eachExecutionsStatsCountAsOnePlanStatisticWithFirstAverageAndMaxRows() {
        List<String> trace = List.of(
                "PARSING IN CURSOR #7 len=30 dep=0 uid=1 oct=3 lid=1 tim=1 hv=1 ad='a' sqlid='d'",
                "/* SQLP_PLAN_X1 */ SELECT 1 FROM t",
                "END OF STMT",
                "STAT #7 id=1 cnt=3 pid=0 pos=1 obj=0 op='TABLE ACCESS FULL T (cr=3 pr=0 pw=0 str=1 time=1 us cost=2 size=0 card=4)'",
                "STAT #7 id=1 cnt=8 pid=0 pos=1 obj=0 op='TABLE ACCESS FULL T (cr=5 pr=0 pw=0 str=1 time=9 us cost=2 size=0 card=4)'");
        String report = OracleTrace.report(trace, TAG);
        // 1st는 첫 실행, avg는 평균, max는 가장 큰 값. 단계 글자는 TKPROF처럼 첫 실행의 것
        assertThat(report).contains("Number of plan statistics captured: 2",
                "         3          6          8  TABLE ACCESS FULL T (cr=3 pr=0 pw=0 time=1 us starts=1 cost=2 size=0 card=4)");
    }

    @Test
    void oracle23LinesWithDiskReadWriteCountsAndBlankLinesAroundTheSqlLookLikeTkprof() {
        // 실제 오라클 23ai(CI)에서 읽은 줄 그대로: 줄마다 끝의 줄바꿈 때문에 SQL 글 앞뒤로 빈 줄이 오고, time 뒤에 dr·dw가 있다
        List<String> trace = List.of(
                "PARSING IN CURSOR #9 len=60 dep=0 uid=136 oct=3 lid=136 tim=1 hv=1 ad='a' sqlid='bndrg5znk01gr'", "",
                "/* SQLP_PLAN_X1 */ SELECT * FROM orders", "",
                "END OF STMT", "",
                "STAT #9 id=1 cnt=2 pid=0 pos=1 obj=0 op='NESTED LOOPS  (cr=9 pr=0 pw=0 str=1 time=64 dr=0 dw=0 us cost=4 size=206 card=2)'", "",
                "STAT #9 id=2 cnt=1 pid=1 pos=1 obj=7 op='TABLE ACCESS BY INDEX ROWID CUSTOMERS (cr=2 pr=0 pw=0 str=1 time=16 dr=0 dw=0 us cost=1 size=61 card=1)'");
        String report = OracleTrace.report(trace, TAG);
        assertThat(report).contains("SQL ID: bndrg5znk01gr Plan Hash: 0\n\n/* SQLP_PLAN_X1 */ SELECT * FROM orders\n\ncall     count",
                "         2          2          2  NESTED LOOPS  (cr=9 pr=0 pw=0 time=64 dr=0 dw=0 us starts=1 cost=4 size=206 card=2)",
                "         1          1          1   TABLE ACCESS BY INDEX ROWID CUSTOMERS (cr=2 pr=0 pw=0 time=16 dr=0 dw=0 us starts=1 cost=1");
    }

    @Test
    void aTraceWithoutTheTaggedStatementIsAnError() {
        assertThatThrownBy(() -> OracleTrace.report(TRACE, "SQLP_PLAN_OTHER"))
                .isInstanceOf(SqlEngineException.class)
                .hasMessageContaining("트레이스");
    }
}
