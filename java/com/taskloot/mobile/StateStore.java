package com.taskloot.mobile;

import android.content.Context;
import org.json.JSONObject;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.nio.charset.StandardCharsets;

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
                + "\"slot\":{\"pity\":0,\"history\":[]},"
                + "\"settings\":{\"triggerChance\":0.5,\"pityLimit\":4,\"allowViaPoll\":false},"
                + "\"daily\":{\"date\":\"\",\"completed\":0,\"grantedCredits\":0},"
                + "\"pendingCredits\":0}";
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
