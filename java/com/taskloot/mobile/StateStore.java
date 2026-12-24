package com.taskloot.mobile;

import android.content.Context;
import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.nio.charset.StandardCharsets;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * 极简本地状态存储：整个界面状态就是一份 JSON（应用私有目录 data.json）。
 * 只负责原子读写，以及 pendingCredits 的原子“取走并清零”。
 */
public final class StateStore {

    private static StateStore instance;

    private final File file;
    private String stateJson;

    private StateStore(Context ctx) {
        file = new File(ctx.getFilesDir(), "data.json");
        if (file.exists()) {
            try (FileInputStream in = new FileInputStream(file)) {
                byte[] buf = new byte[(int) Math.min(file.length(), 2 * 1024 * 1024)];
                int n = in.read(buf);
                stateJson = new String(buf, 0, Math.max(n, 0), StandardCharsets.UTF_8);
                new JSONObject(stateJson); // 校验
            } catch (Exception e) {
                stateJson = null;
            }
        }
        if (stateJson == null || stateJson.trim().isEmpty()) {
            stateJson = defaultState();
            writeAtomic();
        }
    }

    public static synchronized StateStore get(Context ctx) {
        if (instance == null) {
            instance = new StateStore(ctx.getApplicationContext());
        }
        return instance;
    }

    private static String defaultState() {
        return "{\"version\":1,\"goals\":[],\"inventory\":{\"gold\":0,\"diamond\":0},"
                + "\"slot\":{\"history\":[]},"
                + "\"settings\":{\"allowViaPoll\":false,\"soundEnabled\":true,\"soundVolume\":0.8,"
                + "\"subtaskMinMinutes\":10},"
                + "\"daily\":{\"date\":\"\",\"completed\":0,\"grantedCredits\":0,\"runMs\":0},"
                + "\"pendingCredits\":0}";
    }

    public static final class TickResult {
        public final boolean hasActive;
        public final boolean reachedTarget;
        public final String title;
        public final String goalId;
        public final double activeSec;
        public final double targetSec;
        public final double todayRunMs;
        public final String runDate;

        TickResult(boolean hasActive, boolean reachedTarget, String title,
                   String goalId, double activeSec, double targetSec,
                   double todayRunMs, String runDate) {
            this.hasActive = hasActive;
            this.reachedTarget = reachedTarget;
            this.title = title;
            this.goalId = goalId;
            this.activeSec = activeSec;
            this.targetSec = targetSec;
            this.todayRunMs = todayRunMs;
            this.runDate = runDate;
        }

        static TickResult empty() {
            return new TickResult(false, false, "", "", 0.0, 0.0, 0.0, "");
        }
    }

    private static String parentIdOf(JSONObject node) {
        if (node == null || node.isNull("parentId")) return null;
        String p = node.optString("parentId", null);
        return (p == null || p.isEmpty()) ? null : p;
    }

    /**
     * 把一次亮屏时间增量（毫秒）加到当前进行中根任务的聚焦叶子上。
     * 内部以 activeMs 毫秒精度累计，同时同步 activeSec 供 WebView 显示。
     */
    public synchronized TickResult tickActiveTime(long dtMs) {
        try {
            JSONObject obj = new JSONObject(stateJson);
            JSONArray goals = obj.optJSONArray("goals");
            if (goals == null || goals.length() == 0 || dtMs <= 0) {
                return TickResult.empty();
            }
            Map<String, JSONObject> byId = new HashMap<>();
            Map<String, List<JSONObject>> children = new HashMap<>();
            List<JSONObject> roots = new ArrayList<>();
            for (int i = 0; i < goals.length(); i++) {
                JSONObject g = goals.optJSONObject(i);
                if (g == null) continue;
                String id = g.optString("id", "");
                if (id.isEmpty()) continue;
                byId.put(id, g);
                String parentId = parentIdOf(g);
                if (parentId == null) {
                    roots.add(g);
                } else {
                    List<JSONObject> list = children.get(parentId);
                    if (list == null) {
                        list = new ArrayList<>();
                        children.put(parentId, list);
                    }
                    list.add(g);
                }
            }
            JSONObject activeRoot = null;
            for (JSONObject root : roots) {
                if (!root.optBoolean("done", false)
                        && "active".equals(root.optString("status", ""))) {
                    activeRoot = root;
                    break;
                }
            }
            if (activeRoot == null) {
                return TickResult.empty();
            }
            JSONObject leaf = findFocusedLeaf(activeRoot, byId, children);
            if (leaf == null) {
                return TickResult.empty();
            }
            double beforeMs = goalActiveMs(leaf);
            double target = leaf.optDouble("targetSec", 0.0);
            if (Double.isNaN(target)) target = 0.0;
            double afterMs = beforeMs + dtMs;
            double afterSec = afterMs / 1000.0;
            leaf.put("activeMs", afterMs);
            leaf.put("activeSec", afterSec);
            boolean reached = target > 0
                    && beforeMs < target * 1000.0
                    && afterMs >= target * 1000.0;
            String today = LocalDate.now().toString();
            JSONObject daily = obj.optJSONObject("daily");
            if (daily == null) {
                daily = new JSONObject();
                obj.put("daily", daily);
            }
            double runMs;
            if (!today.equals(daily.optString("date", ""))) {
                daily.put("date", today);
                daily.put("completed", 0);
                daily.put("grantedCredits", 0);
                runMs = 0.0;
            } else {
                runMs = daily.optDouble("runMs", 0.0);
                if (Double.isNaN(runMs) || runMs < 0.0) runMs = 0.0;
            }
            runMs += dtMs;
            daily.put("runMs", runMs);
            stateJson = obj.toString();
            writeAtomic();
            return new TickResult(
                    true, reached, leaf.optString("title", ""),
                    leaf.optString("id", ""), afterSec, target, runMs, today
            );
        } catch (Exception e) {
            return TickResult.empty();
        }
    }

    private static double goalActiveMs(JSONObject goal) {
        if (goal == null) return 0.0;
        if (goal.has("activeMs") && !goal.isNull("activeMs")) {
            double ms = goal.optDouble("activeMs", Double.NaN);
            if (!Double.isNaN(ms) && ms >= 0) return ms;
        }
        double sec = goal.optDouble("activeSec", 0.0);
        if (Double.isNaN(sec) || sec < 0) sec = 0.0;
        return sec * 1000.0;
    }

    private static JSONObject findFocusedLeaf(
            JSONObject root,
            Map<String, JSONObject> byId,
            Map<String, List<JSONObject>> children
    ) {
        String focusId = root.isNull("focusId") ? null : root.optString("focusId", null);
        if (focusId != null && !focusId.isEmpty()) {
            JSONObject f = byId.get(focusId);
            if (f != null && !f.optBoolean("done", false)
                    && !children.containsKey(f.optString("id", ""))
                    && isInSubtree(f, root, byId)) {
                return f;
            }
        }
        return firstUnfinishedLeaf(root, children, new HashSet<>());
    }

    private static boolean isInSubtree(
            JSONObject node,
            JSONObject root,
            Map<String, JSONObject> byId
    ) {
        String rootId = root.optString("id", "");
        JSONObject cur = node;
        Set<String> seen = new HashSet<>();
        while (cur != null) {
            String id = cur.optString("id", "");
            if (id.equals(rootId)) return true;
            if (!seen.add(id)) return false;
            String parentId = parentIdOf(cur);
            cur = parentId == null ? null : byId.get(parentId);
        }
        return false;
    }

    private static JSONObject firstUnfinishedLeaf(
            JSONObject node,
            Map<String, List<JSONObject>> children,
            Set<String> seen
    ) {
        String id = node.optString("id", "");
        if (!seen.add(id)) return null;
        List<JSONObject> kids = children.get(id);
        if (kids == null || kids.isEmpty()) {
            return node.optBoolean("done", false) ? null : node;
        }
        List<JSONObject> sorted = new ArrayList<>(kids);
        Collections.sort(sorted, new Comparator<JSONObject>() {
            @Override
            public int compare(JSONObject a, JSONObject b) {
                return Double.compare(
                        b.optDouble("createdAt", 0.0),
                        a.optDouble("createdAt", 0.0)
                );
            }
        });
        for (JSONObject kid : sorted) {
            JSONObject found = firstUnfinishedLeaf(kid, children, seen);
            if (found != null) return found;
        }
        return null;
    }

    public synchronized String getState() {
        return stateJson;
    }

    public synchronized void saveState(String raw) throws Exception {
        saveState(raw, false, false);
    }

    public synchronized void saveState(String raw, boolean force) throws Exception {
        saveState(raw, force, false);
    }

    /**
     * 保存状态。普通保存会保留同名叶子已有的更高 activeMs，以及同日更高的
     * daily.runMs，避免 WebView 提交的略旧状态覆盖原生计时；导入/重置使用
     * force=true 强制覆盖；清零今日统计使用 resetDaily=true 只清 daily.runMs。
     */
    public synchronized void saveState(String raw, boolean force, boolean resetDaily) throws Exception {
        JSONObject incoming = new JSONObject(raw);
        if (!force) {
            try {
                JSONObject existing = new JSONObject(stateJson);
                mergeAuthoritativeTimer(existing, incoming);
            } catch (Exception ignored) {
            }
        }
        if (resetDaily) {
            JSONObject daily = incoming.optJSONObject("daily");
            if (daily == null) {
                daily = new JSONObject();
                incoming.put("daily", daily);
            }
            daily.put("runMs", 0.0);
        }
        stateJson = incoming.toString();
        writeAtomic();
    }

    private static void mergeAuthoritativeTimer(JSONObject existing, JSONObject incoming) throws Exception {
        mergeDaily(existing, incoming);
        JSONArray inGoals = incoming.optJSONArray("goals");
        JSONArray exGoals = existing.optJSONArray("goals");
        if (inGoals == null || exGoals == null) return;

        Map<String, JSONObject> exById = new HashMap<>();
        Set<String> exContainers = new HashSet<>();
        for (int i = 0; i < exGoals.length(); i++) {
            JSONObject g = exGoals.optJSONObject(i);
            if (g == null) continue;
            String id = g.optString("id", "");
            if (id.isEmpty()) continue;
            exById.put(id, g);
            String p = parentIdOf(g);
            if (p != null) exContainers.add(p);
        }
        Set<String> inContainers = new HashSet<>();
        for (int i = 0; i < inGoals.length(); i++) {
            JSONObject g = inGoals.optJSONObject(i);
            if (g == null) continue;
            String p = parentIdOf(g);
            if (p != null) inContainers.add(p);
        }
        for (int i = 0; i < inGoals.length(); i++) {
            JSONObject g = inGoals.optJSONObject(i);
            if (g == null) continue;
            String id = g.optString("id", "");
            if (id.isEmpty() || inContainers.contains(id)) {
                // 分组节点不计时；如果它原本是叶子，清掉旧计时字段
                g.remove("activeMs");
                continue;
            }
            double inMs = goalActiveMs(g);
            JSONObject ex = exById.get(id);
            double mergedMs = inMs;
            if (ex != null && !exContainers.contains(id)) {
                mergedMs = Math.max(inMs, goalActiveMs(ex));
            }
            g.put("activeMs", mergedMs);
            g.put("activeSec", mergedMs / 1000.0);
        }
    }


    private static void mergeDaily(JSONObject existing, JSONObject incoming) throws Exception {
        JSONObject ex = existing.optJSONObject("daily");
        if (ex == null) return;
        JSONObject in = incoming.optJSONObject("daily");
        if (in == null) {
            incoming.put("daily", ex);
            return;
        }
        String exDate = ex.optString("date", "");
        String inDate = in.optString("date", "");
        if (inDate.compareTo(exDate) < 0) {
            incoming.put("daily", ex);
            return;
        }
        if (inDate.equals(exDate)) {
            double exRun = ex.optDouble("runMs", 0.0);
            double inRun = in.optDouble("runMs", 0.0);
            if (Double.isNaN(exRun) || exRun < 0.0) exRun = 0.0;
            if (Double.isNaN(inRun) || inRun < 0.0) inRun = 0.0;
            in.put("runMs", Math.max(exRun, inRun));
        }
    }

    /** 取走并清零待发放额度（给 Via 网页锁脚本轮询用）。 */
    public synchronized int pollPending() {
        try {
            JSONObject obj = new JSONObject(stateJson);
            int n = obj.optInt("pendingCredits", 0);
            if (n != 0) {
                obj.put("pendingCredits", 0);
                stateJson = obj.toString();
                writeAtomic();
            }
            return Math.max(n, 0);
        } catch (Exception e) {
            return 0;
        }
    }

    /** 内置浏览器读取当前剩余滑动额度。 */
    public synchronized int getCredits() {
        try {
            JSONObject obj = new JSONObject(stateJson);
            return Math.max(0, obj.optInt("pendingCredits", 0));
        } catch (Exception e) {
            return 0;
        }
    }

    /**
     * 内置浏览器每滑动一次扣 1 次额度。
     * 返回扣完之后的剩余额度；原本额度为 0 时返回 -1（表示无法放行）。
     */
    public synchronized int consumeCredit() {
        try {
            JSONObject obj = new JSONObject(stateJson);
            int n = Math.max(0, obj.optInt("pendingCredits", 0));
            if (n <= 0) return -1;
            obj.put("pendingCredits", n - 1);
            stateJson = obj.toString();
            writeAtomic();
            return n - 1;
        } catch (Exception e) {
            return -1;
        }
    }

    /** 设置里是否允许 Via 脚本通过 /poll 领取额度（默认关闭，只用内置浏览器）。 */
    public synchronized boolean isViaPollEnabled() {
        try {
            JSONObject obj = new JSONObject(stateJson);
            JSONObject settings = obj.optJSONObject("settings");
            return settings != null && settings.optBoolean("allowViaPoll", false);
        } catch (Exception e) {
            return false;
        }
    }

    private void writeAtomic() {
        File tmp = new File(file.getParentFile(), "data.json.tmp");
        try (FileOutputStream out = new FileOutputStream(tmp)) {
            out.write(stateJson.getBytes(StandardCharsets.UTF_8));
            out.flush();
            out.getFD().sync();
        } catch (Exception e) {
            return;
        }
        if (!tmp.renameTo(file)) {
            try (FileOutputStream out = new FileOutputStream(file)) {
                out.write(stateJson.getBytes(StandardCharsets.UTF_8));
            } catch (Exception ignored) {
            }
            //noinspection ResultOfMethodCallIgnored
            tmp.delete();
        }
    }
}
