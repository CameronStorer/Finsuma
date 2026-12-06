package com.cameronstorer.finsuma.util;

import android.app.Activity;
import android.content.Context;
import android.content.SharedPreferences;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.util.Log;

import androidx.media3.common.MediaItem;
import androidx.media3.common.Player;
import androidx.media3.session.MediaBrowser;

import com.cameronstorer.finsuma.App;
import com.cameronstorer.finsuma.service.MediaManager;
import com.cameronstorer.finsuma.subsonic.base.ApiResponse;
import com.cameronstorer.finsuma.subsonic.models.Child;
import com.google.android.material.dialog.MaterialAlertDialogBuilder;
import com.google.common.util.concurrent.ListenableFuture;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.function.Consumer;

import okhttp3.MediaType;
import okhttp3.Request;
import okhttp3.RequestBody;
import okhttp3.Response;

/**
 * Finsuma: the hub on the Satsuma server (server/yt-download/hub.py), shared with the desktop app.
 * Reports what this phone is playing, logs plays, keeps playback live across devices (or, with live
 * sync off, offers to continue another device's session), shares the Auto DJ settings, and feeds the "On repeat" home row. Everything is best effort:
 * with an older or unreachable Finsuma server the app just behaves as before.
 */
public final class FinsumaHub {
    private static final String TAG = "FinsumaHub";
    private static final String PREFS = "finsuma_hub";
    private static final MediaType JSON = MediaType.get("application/json");
    private static final long HEARTBEAT_MS = 15_000L;
    private static final long BASE_CACHE_MS = 10 * 60_000L;
    private static final long BACKOFF_MS = 5 * 60_000L;
    private static final long RESUME_RECHECK_MS = 2 * 60_000L;
    private static final long LIVE_RECHECK_MS = 10_000L;
    private static final long LIVE_POLL_MS = 5_000L;
    private static final int MAX_QUEUE = 1000;
    private static final ExecutorService IO = Executors.newSingleThreadExecutor();
    private static final Handler MAIN = new Handler(Looper.getMainLooper());

    private static String base;
    private static long baseFoundAt;
    private static long pausedUntil;
    private static long lastHeartbeat;
    private static long lastResumeCheck;
    private static double dismissedResume;
    private static long lastLivePoll;
    private static volatile boolean livePolling;
    /** The device whose session this phone holds, so pressing play can catch up with it. */
    private static volatile String followed;

    private FinsumaHub() {}

    // ------------------------------------------------------------------ plumbing

    private static SharedPreferences prefs(Context context) {
        return context.getApplicationContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    public static String deviceId(Context context) {
        String id = prefs(context).getString("device_id", null);
        if (id == null) {
            id = "android-" + UUID.randomUUID().toString().replace("-", "").substring(0, 12);
            prefs(context).edit().putString("device_id", id).apply();
        }
        return id;
    }

    /** Runs a hub call off the main thread; returns the JSON reply or null. Call on IO only. */
    private static JSONObject call(Context context, String method, String path, JSONObject body) {
        long now = SystemClock.elapsedRealtime();
        if (now < pausedUntil) return null;
        try {
            if (base == null || now - baseFoundAt > BASE_CACHE_MS) {
                base = FinsumaService.reachableBase(context);
                baseFoundAt = now;
            }
            if (base == null) throw new IllegalStateException("Satsuma server not reachable");
            Request.Builder builder = FinsumaService.authed(context, base + path);
            if (body != null) builder.method(method, RequestBody.create(body.toString(), JSON));
            try (Response response = FinsumaService.HTTP.newCall(builder.build()).execute()) {
                if (!response.isSuccessful() || response.body() == null) {
                    throw new IllegalStateException("hub " + path + " answered " + response.code());
                }
                return new JSONObject(response.body().string());
            }
        } catch (Exception e) {
            Log.d(TAG, "Hub unavailable, retrying in 5 minutes: " + e.getMessage());
            pausedUntil = now + BACKOFF_MS;
            base = null;
            return null;
        }
    }

    private static JSONObject songJson(Bundle extras) throws Exception {
        if (extras == null || extras.getString("id") == null) return null;
        if (!Constants.MEDIA_TYPE_MUSIC.equals(extras.getString("type"))) return null;
        return new JSONObject()
                .put("id", extras.getString("id"))
                .put("title", extras.getString("title"))
                .put("artist", extras.getString("artist"))
                .put("artistId", extras.getString("artistId"))
                .put("album", extras.getString("album"))
                .put("albumId", extras.getString("albumId"))
                .put("coverArt", extras.getString("coverArtId"))
                .put("duration", extras.getInt("duration"));
    }

    // ------------------------------------------------------------------ devices and plays

    /** Tell the hub what this phone is playing. Call on the main thread (reads the player). */
    public static void reportDevice(Context context, Player player, boolean force) {
        long now = SystemClock.elapsedRealtime();
        if (!force && now - lastHeartbeat < HEARTBEAT_MS) return;
        lastHeartbeat = now;
        try {
            MediaItem current = player.getCurrentMediaItem();
            JSONObject song = current != null ? songJson(current.mediaMetadata.extras) : null;
            JSONArray queue = new JSONArray();
            int count = Math.min(player.getMediaItemCount(), MAX_QUEUE);
            for (int i = 0; i < count; i++) {
                Bundle extras = player.getMediaItemAt(i).mediaMetadata.extras;
                String id = extras != null ? extras.getString("id") : null;
                queue.put(id != null ? id : player.getMediaItemAt(i).mediaId);
            }
            JSONObject body = new JSONObject()
                    .put("name", Build.MODEL)
                    .put("platform", "android")
                    .put("playing", song != null && player.isPlaying())
                    .put("position", player.getCurrentPosition() / 1000.0)
                    .put("index", player.getCurrentMediaItemIndex())
                    .put("queue", song != null ? queue : new JSONArray());
            if (song != null) body.put("song", song);
            Context app = context.getApplicationContext();
            IO.execute(() -> call(app, "PUT", "/devices/" + deviceId(app), body));
        } catch (Exception e) {
            Log.d(TAG, "reportDevice: " + e.getMessage());
        }
    }

    /** Log a counted play (same moment the server scrobble is sent). */
    public static void recordPlay(MediaItem item) {
        if (item == null) return;
        try {
            JSONObject song = songJson(item.mediaMetadata.extras);
            if (song == null) return;
            Context app = App.getContext();
            JSONObject body = new JSONObject()
                    .put("deviceId", deviceId(app))
                    .put("playedAt", System.currentTimeMillis())
                    .put("song", song);
            IO.execute(() -> call(app, "POST", "/plays", body));
        } catch (Exception e) {
            Log.d(TAG, "recordPlay: " + e.getMessage());
        }
    }

    // ------------------------------------------------------------------ continue from another device

    /**
     * On app open: sync settings, then pick up a newer session from another device. With live
     * sync (the default) it is loaded right away, ready to play; otherwise "Continue from Desktop
     * at 2:31?" is offered.
     */
    public static void onAppResume(Activity activity, ListenableFuture<MediaBrowser> browser) {
        Context app = activity.getApplicationContext();
        IO.execute(() -> syncSettings(app));
        boolean live = Preferences.isLiveSyncEnabled();
        long now = SystemClock.elapsedRealtime();
        if (now - lastResumeCheck < (live ? LIVE_RECHECK_MS : RESUME_RECHECK_MS)) return;
        lastResumeCheck = now;
        IO.execute(() -> {
            JSONObject reply = call(app, "GET", "/resume?device=" + deviceId(app), null);
            JSONObject device = reply != null ? reply.optJSONObject("resume") : null;
            JSONObject song = device != null ? device.optJSONObject("song") : null;
            if (song == null) return;
            if (live) {
                double position = livePosition(device, reply.optDouble("now", 0));
                MAIN.post(() -> pickUp(activity, browser, device, song, position));
            } else if (device.optDouble("played") != dismissedResume) {
                MAIN.post(() -> showResume(activity, browser, device, song));
            }
        });
    }

    /** Where another device is in its song now, in seconds (server clock). */
    private static double livePosition(JSONObject device, double serverNow) {
        double position = device.optDouble("position", 0);
        if (device.optBoolean("playing") && serverNow > 0) {
            position += Math.max(0, serverNow - device.optDouble("updated", serverNow));
        }
        return position;
    }

    private static boolean isPlaying(ListenableFuture<MediaBrowser> browser) {
        try {
            return browser != null && browser.isDone() && browser.get().isPlaying();
        } catch (Exception ignored) {
            return false; // no player yet: nothing is playing
        }
    }

    private static String currentSongId(Player player) {
        MediaItem item = player != null ? player.getCurrentMediaItem() : null;
        Bundle extras = item != null ? item.mediaMetadata.extras : null;
        return extras != null ? extras.getString("id") : null;
    }

    /** Live sync: load the newer session ready to play, without asking. */
    private static void pickUp(Activity activity, ListenableFuture<MediaBrowser> browser,
                               JSONObject device, JSONObject song, double position) {
        if (isPlaying(browser)) return;
        followed = device.optString("id");
        try {
            if (browser != null && browser.isDone()
                    && song.optString("id").equals(currentSongId(browser.get()))) {
                return; // already holding this song: play catches up with the other device
            }
        } catch (Exception ignored) {
            // no player yet
        }
        startSession(activity, browser, device, (long) (position * 1000), false);
        long at = (long) position;
        android.widget.Toast.makeText(activity.getApplicationContext(),
                String.format(Locale.US, "Picked up from %s at %d:%02d",
                        device.optString("name", "your other device"), at / 60, at % 60),
                android.widget.Toast.LENGTH_SHORT).show();
    }

    /**
     * Live sync, while this phone plays (called every second from the player service, polls
     * every 5 s): when another device started playing after us, it has the music now, so pause.
     */
    public static void checkLive(Context context, Player player) {
        long now = SystemClock.elapsedRealtime();
        if (livePolling || now - lastLivePoll < LIVE_POLL_MS || !Preferences.isLiveSyncEnabled()) return;
        lastLivePoll = now;
        livePolling = true;
        Context app = context.getApplicationContext();
        IO.execute(() -> {
            try {
                JSONObject reply = call(app, "GET", "/devices", null);
                JSONArray devices = reply != null ? reply.optJSONArray("devices") : null;
                if (devices == null) return;
                String me = deviceId(app);
                JSONObject mine = null;
                JSONObject newer = null;
                for (int i = 0; i < devices.length(); i++) {
                    JSONObject d = devices.optJSONObject(i);
                    if (d != null && me.equals(d.optString("id"))) mine = d;
                }
                if (mine == null || !mine.optBoolean("playing")) return; // not reported yet
                double myStart = mine.optDouble("started", 0);
                for (int i = 0; i < devices.length(); i++) {
                    JSONObject d = devices.optJSONObject(i);
                    if (d == null || me.equals(d.optString("id")) || !d.optBoolean("online")
                            || !d.optBoolean("playing") || d.optJSONObject("song") == null) continue;
                    double started = d.optDouble("started", 0);
                    if (started > myStart && (newer == null || started > newer.optDouble("started", 0))) {
                        newer = d;
                    }
                }
                if (newer == null) return;
                JSONObject leader = newer;
                MAIN.post(() -> {
                    if (!player.isPlaying()) return;
                    player.pause();
                    followed = leader.optString("id");
                    android.widget.Toast.makeText(app,
                            "Now playing on " + leader.optString("name", "another device"),
                            android.widget.Toast.LENGTH_SHORT).show();
                });
            } finally {
                livePolling = false;
            }
        });
    }

    /** Live sync: pressing play on a held session jumps to where the other device is now. */
    public static void onPlayStarted(Context context, Player player) {
        String from = followed;
        followed = null;
        String songId = currentSongId(player);
        if (from == null || songId == null || !Preferences.isLiveSyncEnabled()) return;
        Context app = context.getApplicationContext();
        IO.execute(() -> {
            JSONObject reply = call(app, "GET", "/devices", null);
            JSONArray devices = reply != null ? reply.optJSONArray("devices") : null;
            if (devices == null) return;
            for (int i = 0; i < devices.length(); i++) {
                JSONObject d = devices.optJSONObject(i);
                JSONObject song = d != null ? d.optJSONObject("song") : null;
                if (song == null || !from.equals(d.optString("id")) || !songId.equals(song.optString("id"))) continue;
                long target = (long) (livePosition(d, reply.optDouble("now", 0)) * 1000);
                MAIN.post(() -> {
                    long duration = player.getDuration();
                    if (songId.equals(currentSongId(player))
                            && Math.abs(target - player.getCurrentPosition()) > 2000
                            && (duration <= 0 || target < duration)) {
                        player.seekTo(target);
                    }
                });
                return;
            }
        });
    }

    private static void showResume(Activity activity, ListenableFuture<MediaBrowser> browser,
                                   JSONObject device, JSONObject song) {
        if (activity.isFinishing() || activity.isDestroyed() || isPlaying(browser)) return;
        long position = (long) device.optDouble("position", 0);
        String at = String.format(Locale.US, "%d:%02d", position / 60, position % 60);
        String message = song.optString("title", "") + " - " + song.optString("artist", "");
        new MaterialAlertDialogBuilder(activity)
                .setTitle("Continue from " + device.optString("name", "your other device") + " at " + at + "?")
                .setMessage(message)
                .setNegativeButton("Not now", (d, w) -> dismissedResume = device.optDouble("played"))
                .setPositiveButton("Continue", (d, w) -> startSession(activity, browser, device,
                        (long) (device.optDouble("position", 0) * 1000), true))
                .show();
    }

    private static void startSession(Activity activity, ListenableFuture<MediaBrowser> browser,
                                     JSONObject device, long positionMs, boolean play) {
        dismissedResume = device.optDouble("played");
        JSONArray queue = device.optJSONArray("queue");
        String songId = device.optJSONObject("song").optString("id");
        int index = device.optInt("index", 0);
        IO.execute(() -> {
            List<String> ids = new ArrayList<>();
            if (queue != null && queue.length() > 0) {
                int start = Math.max(0, index - 50);
                int end = Math.min(queue.length(), index + 200);
                for (int i = start; i < end; i++) ids.add(queue.optString(i));
            } else {
                ids.add(songId);
            }
            List<Child> songs = fetchSongs(ids);
            int startIndex = 0;
            for (int i = 0; i < songs.size(); i++) {
                if (songs.get(i).getId().equals(songId)) {
                    startIndex = i;
                    break;
                }
            }
            final int finalIndex = startIndex;
            if (!songs.isEmpty()) {
                MAIN.post(() -> {
                    // Live pickup waits for play; never cut in if something started meanwhile.
                    if (!play && isPlaying(browser)) return;
                    MediaManager.startQueue(browser, songs, finalIndex, positionMs, play);
                });
            }
        });
    }

    /** Full songs from the music server, in order, skipping any it no longer has. Call on IO. */
    private static List<Child> fetchSongs(List<String> ids) {
        List<Child> songs = new ArrayList<>();
        for (String id : ids) {
            try {
                retrofit2.Response<ApiResponse> response = App.getSubsonicClientInstance(false)
                        .getBrowsingClient().getSong(id).execute();
                ApiResponse body = response.body();
                if (body != null && body.getSubsonicResponse().getSong() != null) {
                    songs.add(body.getSubsonicResponse().getSong());
                }
            } catch (Exception e) {
                Log.d(TAG, "getSong " + id + ": " + e.getMessage());
            }
        }
        return songs;
    }

    // ------------------------------------------------------------------ shared settings

    private static JSONObject localAutoDj() throws Exception {
        return new JSONObject()
                .put("enabled", Preferences.isAutoDjEnabled())
                .put("mode", Preferences.getAutoDjMode())
                .put("songStrategy", Preferences.getAutoDjStrategy())
                .put("itemCount", Preferences.getAutoDjItemCount())
                .put("timing", Preferences.getAutoDjTiming())
                .put("onlySimilar", Preferences.isAutoDjOnlySimilar())
                .put("allowDuplicates", Preferences.isAutoDjAllowDuplicates())
                .put("smoothTransitions", Preferences.isAutoDjSmoothTransitions());
    }

    private static void applyAutoDj(JSONObject remote) {
        SharedPreferences.Editor edit = App.getInstance().getPreferences().edit();
        if (remote.has("enabled")) edit.putBoolean(Preferences.AUTO_DJ_ENABLED, remote.optBoolean("enabled"));
        if (remote.has("mode")) edit.putString("auto_dj_mode", remote.optString("mode"));
        if (remote.has("songStrategy")) edit.putString("auto_dj_strategy", remote.optString("songStrategy"));
        if (remote.has("itemCount")) edit.putInt("auto_dj_item_count", remote.optInt("itemCount"));
        if (remote.has("timing")) edit.putInt("auto_dj_timing", remote.optInt("timing"));
        if (remote.has("onlySimilar")) edit.putBoolean("auto_dj_only_similar", remote.optBoolean("onlySimilar"));
        if (remote.has("allowDuplicates")) edit.putBoolean("auto_dj_allow_duplicates", remote.optBoolean("allowDuplicates"));
        if (remote.has("smoothTransitions")) edit.putBoolean("auto_dj_smooth_transitions", remote.optBoolean("smoothTransitions"));
        edit.apply();
    }

    /**
     * Two-way sync of the Auto DJ settings: a newer copy on the server wins, otherwise a local
     * change since the last sync is sent up. Call on IO.
     */
    private static void syncSettings(Context context) {
        try {
            JSONObject reply = call(context, "GET", "/settings", null);
            if (reply == null) return;
            SharedPreferences prefs = prefs(context);
            double syncedAt = Double.longBitsToDouble(prefs.getLong("settings_synced_at", 0));
            double updated = reply.optDouble("updated", 0);
            JSONObject remote = reply.optJSONObject("settings");
            JSONObject remoteAutoDj = remote != null ? remote.optJSONObject("autoDJ") : null;
            if (remoteAutoDj != null && updated > syncedAt) {
                applyAutoDj(remoteAutoDj);
                prefs.edit()
                        .putLong("settings_synced_at", Double.doubleToLongBits(updated))
                        .putString("settings_synced_json", localAutoDj().toString())
                        .apply();
                return;
            }
            String local = localAutoDj().toString();
            if (!local.equals(prefs.getString("settings_synced_json", null))) {
                // Merge into the server copy so desktop-only keys (album strategy) are kept.
                JSONObject merged = remoteAutoDj != null ? remoteAutoDj : new JSONObject();
                JSONObject mine = new JSONObject(local);
                for (java.util.Iterator<String> keys = mine.keys(); keys.hasNext(); ) {
                    String key = keys.next();
                    merged.put(key, mine.get(key));
                }
                JSONObject saved = call(context, "PUT", "/settings", new JSONObject().put("autoDJ", merged));
                if (saved != null) {
                    prefs.edit()
                            .putLong("settings_synced_at", Double.doubleToLongBits(saved.optDouble("updated", 0)))
                            .putString("settings_synced_json", local)
                            .apply();
                }
            }
        } catch (Exception e) {
            Log.d(TAG, "syncSettings: " + e.getMessage());
        }
    }

    // ------------------------------------------------------------------ home rows

    /** Songs you have played most in the last 30 days, on any device. Delivered on the main thread. */
    public static void fetchOnRepeat(Context context, Consumer<List<Child>> done) {
        Context app = context.getApplicationContext();
        IO.execute(() -> {
            JSONObject home = call(app, "GET", "/home", null);
            JSONArray rows = home != null ? home.optJSONArray("onRepeat") : null;
            if (rows == null || rows.length() == 0) return;
            List<String> ids = new ArrayList<>();
            for (int i = 0; i < Math.min(rows.length(), 20); i++) {
                JSONObject song = rows.optJSONObject(i);
                if (song != null) ids.add(song.optString("id"));
            }
            List<Child> songs = fetchSongs(ids);
            if (!songs.isEmpty()) MAIN.post(() -> done.accept(songs));
        });
    }

    // ------------------------------------------------------------------ daily mixes

    /** Today's mixes (rebuilt by the server each day, never stored). Delivered on the main thread. */
    public static void fetchMixes(Context context, Consumer<JSONArray> done) {
        Context app = context.getApplicationContext();
        int tz = java.util.TimeZone.getDefault().getOffset(System.currentTimeMillis()) / 60_000;
        IO.execute(() -> {
            JSONObject reply = call(app, "GET", "/mixes?tz=" + tz, null);
            JSONArray mixes = reply != null ? reply.optJSONArray("mixes") : null;
            if (mixes != null && mixes.length() > 0) MAIN.post(() -> done.accept(mixes));
        });
    }

    /** Lets you pick one of today's mixes, then plays it. */
    public static void showMixes(Activity activity, ListenableFuture<MediaBrowser> browser, JSONArray mixes) {
        String[] labels = new String[mixes.length()];
        for (int i = 0; i < mixes.length(); i++) {
            JSONObject mix = mixes.optJSONObject(i);
            labels[i] = mix.optString("title") + "\n" + mix.optString("description");
        }
        new MaterialAlertDialogBuilder(activity)
                .setTitle("Today's mixes")
                .setItems(labels, (d, which) -> {
                    JSONArray songs = mixes.optJSONObject(which).optJSONArray("songs");
                    if (songs == null) return;
                    List<String> ids = new ArrayList<>();
                    for (int i = 0; i < songs.length(); i++) ids.add(songs.optJSONObject(i).optString("id"));
                    IO.execute(() -> {
                        List<Child> found = fetchSongs(ids);
                        if (!found.isEmpty()) MAIN.post(() -> MediaManager.startQueue(browser, found, 0));
                    });
                })
                .show();
    }
}
