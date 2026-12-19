package com.taskloot.mobile;

import android.content.Context;
import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.nio.charset.StandardCharsets;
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
                + "\"daily\":{\"date\":\"\",\"completed\":0,\"grantedCredits\":0},"
                + "\"pendingCredits\":0}";
    }

    public static final class TickResult {
        public final boolean hasActive;
        public final boolean reachedTarget;
        public final String title;

        TickResult(boolean hasActive, boolean reachedTarget, String title) {
            this.hasActive = hasActive;
            this.reachedTarget = reachedTarget;
            this.title = title;
        }
    }

    private static String parentIdOf(JSONObject node) {
        if (node == null || node.isNull("parentId")) return null;
        String p = node.optString("parentId", null);
        return (p == null || p.isEmpty()) ? null : p;
    }

    /**
     * 把一次亮屏时间增量加到当前进行中根任务的聚焦叶子上。
     * 分组节点不直接计时；没有进行中任务或没有未完成叶子时返回 hasActive=false。
     */
    public synchronized TickResult tickActiveTime(double dtSeconds) {
        try {
            JSONObject obj = new JSONObject(stateJson);
            JSONArray goals = obj.optJSONArray("goals");
            if (goals == null || goals.length() == 0 || dtSeconds <= 0) {
                return new TickResult(false, false, "");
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
                return new TickResult(false, false, "");
            }
            JSONObject leaf = findFocusedLeaf(activeRoot, byId, children);
            if (leaf == null) {
                return new TickResult(false, false, "");
            }
            double before = leaf.optDouble("activeSec", 0.0);
            if (Double.isNaN(before)) before = 0.0;
            double target = leaf.optDouble("targetSec", 0.0);
            if (Double.isNaN(target)) target = 0.0;
            double after = Math.round((before + dtSeconds) * 10.0) / 10.0;
            leaf.put("activeSec", after);
            boolean reached = target > 0 && before < target && after >= target;
            stateJson = obj.toString();
            writeAtomic();
            return new TickResult(true, reached, leaf.optString("title", ""));
        } catch (Exception e) {
            return new TickResult(false, false, "");
        }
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
        JSONObject obj = new JSONObject(raw);
        stateJson = obj.toString();
        writeAtomic();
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
