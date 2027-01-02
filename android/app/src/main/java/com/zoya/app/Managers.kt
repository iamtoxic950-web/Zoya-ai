package com.zoya.app

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.BatteryManager
import android.os.Build
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.net.Uri
import android.provider.AlarmClock
import android.provider.MediaStore
import android.provider.Settings
import org.json.JSONObject

class AccessibilityManager(private val context: Context) {
    fun isEnabled(): Boolean {
        return ZoyaAccessibilityService.isRunning()
    }

    fun readScreenText(): String {
        val service = ZoyaAccessibilityService.instance
        return service?.extractActiveScreenText() ?: "Accessibility Service is not enabled. Please enable NEC in Android Settings > Accessibility."
    }

    fun readScreenSnapshot(): JSONObject {
        val service = ZoyaAccessibilityService.instance
        if (service == null) {
            return JSONObject().apply {
                put("success", false)
                put("error", "Accessibility Service is not enabled. Please enable NEC in Android Settings > Accessibility.")
            }
        }
        return service.extractActiveScreenSnapshot()
    }

    fun takeScreenshot(): Pair<Boolean, JSONObject> {
        val service = ZoyaAccessibilityService.instance
        if (service == null) {
            return Pair(
                false,
                JSONObject().apply {
                    put("success", false)
                    put("error", "Enable NEC Accessibility Service in Android Settings to capture screenshots.")
                }
            )
        }
        return service.captureScreenshotSync()
    }

    fun performAction(action: String, textToTap: String?, confirmed: Boolean = false): Boolean {
        val service = ZoyaAccessibilityService.instance ?: return false
        return service.performAction(action, textToTap, confirmed)
    }

    fun performScreenAction(
        action: String,
        targetText: String?,
        text: String?,
        direction: String?,
        xPercent: Double,
        yPercent: Double,
        submit: Boolean,
        confirmed: Boolean = false
    ): Pair<Boolean, String> {
        val norm = action.trim().lowercase()
        val pointer = ZoyaScreenPointer.getInstance(context)
        val dm = context.resources.displayMetrics
        val w = dm.widthPixels.toFloat().coerceAtLeast(320f)
        val h = dm.heightPixels.toFloat().coerceAtLeast(480f)

        if (norm == "hide_pointer" || norm == "hide") {
            pointer.hide()
            return Pair(true, "Screen pointer hidden")
        }

        if (norm == "play" || norm == "pause" || norm == "next" || norm == "previous" || norm == "prev") {
            pointer.showAction(w * 0.5f, h * 0.5f, norm.replaceFirstChar { it.uppercase() })
            val ok = ZoyaAccessibilityService.performMediaKey(context, norm)
            return Pair(ok, if (ok) "Media $norm executed" else "Media $norm failed")
        }

        val service = ZoyaAccessibilityService.instance
        if (service == null) {
            return Pair(false, "Enable NEC Accessibility Service in Android Settings to allow screen gestures.")
        }

        return service.executeScreenCommand(action, targetText, text, direction, xPercent, yPercent, submit, confirmed)
    }
}

class OverlayManager(private val context: Context) {
    private val floatingHUD = ZoyaFloatingHUD.getInstance(context)

    fun hasPermission(): Boolean {
        return ZoyaFloatingHUD.hasOverlayPermission(context)
    }

    fun showOverlay(text: String? = null): Boolean {
        return floatingHUD.show(text ?: "NEC")
    }

    fun hideOverlay(): Boolean {
        return floatingHUD.hide()
    }

    fun updateState(
        listening: Boolean,
        speaking: Boolean,
        processing: Boolean,
        status: String?,
        stateName: String? = null,
        subtitle: String? = null,
        body: String? = null,
        progress: Int = -1
    ) {
        floatingHUD.updateState(listening, speaking, processing, status, stateName, subtitle, body, progress)
    }
}

class DeviceManager(private val context: Context) {
    private val appAliases: Map<String, List<String>> = mapOf(
        "yt" to listOf("youtube"),
        "youtube" to listOf("youtube"),
        "wa" to listOf("whatsapp", "whatsapp business"),
        "whatsapp" to listOf("whatsapp", "whatsapp business"),
        "insta" to listOf("instagram"),
        "ig" to listOf("instagram"),
        "fb" to listOf("facebook"),
        "tg" to listOf("telegram"),
        "playstore" to listOf("google play store", "play store"),
        "play store" to listOf("google play store", "play store"),
        "mail" to listOf("gmail", "email"),
        "email" to listOf("gmail", "email"),
        "calc" to listOf("calculator"),
        "map" to listOf("maps", "google maps"),
        "maps" to listOf("maps", "google maps"),
        "cam" to listOf("camera"),
        "camera" to listOf("camera"),
        "dialer" to listOf("phone", "contacts"),
        "phone" to listOf("phone", "dialer"),
        "sms" to listOf("messages", "messaging"),
        "messages" to listOf("messages", "messaging"),
        "gallery" to listOf("gallery", "photos", "google photos"),
        "photos" to listOf("photos", "google photos", "gallery"),
        "alarm" to listOf("clock", "alarms"),
        "clock" to listOf("clock"),
        "files" to listOf("files", "file manager", "my files"),
        "file manager" to listOf("files", "file manager", "my files"),
        "browser" to listOf("chrome", "browser", "brave", "firefox", "edge")
    )

    private fun normalizeCompact(input: String): String {
        return input.lowercase().replace(Regex("[^a-z0-9]"), "")
    }

    fun openApp(appName: String): Boolean {
        return openAppWithResult(appName).first
    }

    fun openAppWithResult(appName: String): Pair<Boolean, String> {
        val rawTarget = appName.trim()
        if (rawTarget.isEmpty()) {
            return Pair(false, "No app name provided.")
        }

        val pm: PackageManager = context.packageManager
        val cleanTarget = rawTarget.lowercase().replace(Regex("\\s+"), " ").trim()
        val compactTarget = normalizeCompact(cleanTarget)
        val allowSelf = cleanTarget == "nec" || cleanTarget == "nec assistant"
        val aliasCandidates = appAliases[cleanTarget] ?: appAliases[compactTarget] ?: emptyList()

        try {
            val launcherIntent = Intent(Intent.ACTION_MAIN).apply {
                addCategory(Intent.CATEGORY_LAUNCHER)
            }
            val resolveInfos = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                pm.queryIntentActivities(launcherIntent, PackageManager.ResolveInfoFlags.of(0L))
            } else {
                @Suppress("DEPRECATION")
                pm.queryIntentActivities(launcherIntent, 0)
            }

            var bestScore = 0
            var bestLabel = ""
            var bestPackage = ""
            var bestActivity = ""

            for (ri in resolveInfos) {
                val ai = ri.activityInfo ?: continue
                val pkg = ai.packageName ?: continue
                if (!allowSelf && pkg == context.packageName) continue

                val label = ri.loadLabel(pm)?.toString()?.trim().orEmpty()
                if (label.isEmpty()) continue
                val lowerLabel = label.lowercase().replace(Regex("\\s+"), " ").trim()
                val compactLabel = normalizeCompact(lowerLabel)
                val pkgLower = pkg.lowercase()
                val pkgParts = pkgLower.split('.')

                var score = 0
                if (lowerLabel == cleanTarget) {
                    score = 1000
                } else if (compactTarget.isNotEmpty() && compactLabel == compactTarget) {
                    score = 950
                } else if (aliasCandidates.any { lowerLabel == it || compactLabel == normalizeCompact(it) }) {
                    score = 900
                } else if (pkgParts.any { it == compactTarget && compactTarget.length >= 3 }) {
                    score = 860
                } else if (lowerLabel.startsWith(cleanTarget)) {
                    score = 780 - (lowerLabel.length - cleanTarget.length).coerceAtMost(80)
                } else if (aliasCandidates.any { lowerLabel.contains(it) }) {
                    score = 720
                } else if (cleanTarget.length >= 3 && Regex("\\b${Regex.escape(cleanTarget)}\\b").containsMatchIn(lowerLabel)) {
                    score = 680 - (lowerLabel.length - cleanTarget.length).coerceAtMost(80)
                } else if (cleanTarget.length >= 3 && lowerLabel.contains(cleanTarget)) {
                    score = 540 - (lowerLabel.length - cleanTarget.length).coerceAtMost(80)
                } else if (compactTarget.length >= 3 && compactLabel.contains(compactTarget)) {
                    score = 480 - (compactLabel.length - compactTarget.length).coerceAtMost(80)
                }

                if (score > bestScore) {
                    bestScore = score
                    bestLabel = label
                    bestPackage = pkg
                    bestActivity = ai.name
                }
            }

            if (bestScore >= 400 && bestPackage.isNotEmpty()) {
                val launchIntent = pm.getLaunchIntentForPackage(bestPackage) ?: Intent(Intent.ACTION_MAIN).apply {
                    addCategory(Intent.CATEGORY_LAUNCHER)
                    setClassName(bestPackage, bestActivity)
                }
                launchIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_RESET_TASK_IF_NEEDED)
                context.startActivity(launchIntent)
                return Pair(true, "Opened $bestLabel")
            }

            // Fallback: try direct package name if user/model passed one
            if (rawTarget.contains('.') && !rawTarget.contains(' ')) {
                val directIntent = pm.getLaunchIntentForPackage(rawTarget)
                if (directIntent != null) {
                    directIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_RESET_TASK_IF_NEEDED)
                    context.startActivity(directIntent)
                    return Pair(true, "Opened $rawTarget")
                }
            }

            // Final fallback for device Settings requests
            if (cleanTarget == "settings" || cleanTarget == "android settings" || cleanTarget == "system settings") {
                val settingsIntent = Intent(Settings.ACTION_SETTINGS).apply {
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                }
                context.startActivity(settingsIntent)
                return Pair(true, "Opened Android Settings")
            }

            return Pair(false, "App '$rawTarget' was not found among installed apps on this device.")
        } catch (e: Exception) {
            return Pair(false, "Failed to open '$rawTarget': ${e.message ?: "unknown error"}")
        }
    }

    fun getDeviceInfo(): JSONObject {
        return JSONObject().apply {
            put("model", Build.MODEL)
            put("manufacturer", Build.MANUFACTURER)
            put("androidVersion", Build.VERSION.RELEASE)
            put("sdkInt", Build.VERSION.SDK_INT)
            put("device", Build.DEVICE)
        }
    }

    fun getBatteryStatus(): JSONObject {
        val bm = context.getSystemService(Context.BATTERY_SERVICE) as? BatteryManager
        val level = bm?.getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY) ?: -1
        val isCharging = bm?.isCharging ?: false

        return JSONObject().apply {
            put("level", level)
            put("isCharging", isCharging)
        }
    }

    fun getNetworkStatus(): JSONObject {
        val cm = context.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
        var isConnected = false
        var connectionType = "none"

        if (cm != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            val network = cm.activeNetwork
            val capabilities = cm.getNetworkCapabilities(network)
            if (capabilities != null) {
                isConnected = capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
                connectionType = when {
                    capabilities.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) -> "wifi"
                    capabilities.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) -> "cellular"
                    capabilities.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET) -> "ethernet"
                    else -> "other"
                }
            }
        }

        return JSONObject().apply {
            put("connected", isConnected)
            put("type", connectionType)
        }
    }

    fun readClipboard(): String {
        val cm = context.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager
        return cm?.primaryClip?.getItemAt(0)?.text?.toString() ?: ""
    }

    fun writeClipboard(text: String): Boolean {
        val cm = context.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager ?: return false
        val clip = ClipData.newPlainText("NEC Assistant", text)
        cm.setPrimaryClip(clip)
        return true
    }

    fun setAlarm(hour: Int, minute: Int, label: String): Pair<Boolean, String> {
        val h = hour.coerceIn(0, 23)
        val m = minute.coerceIn(0, 59)
        return try {
            val intent = Intent(AlarmClock.ACTION_SET_ALARM).apply {
                putExtra(AlarmClock.EXTRA_HOUR, h)
                putExtra(AlarmClock.EXTRA_MINUTES, m)
                if (label.isNotBlank()) {
                    putExtra(AlarmClock.EXTRA_MESSAGE, label.trim())
                }
                putExtra(AlarmClock.EXTRA_SKIP_UI, false)
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            context.startActivity(intent)
            val hh = "%02d".format(h)
            val mm = "%02d".format(m)
            Pair(true, "Opened Clock to set alarm for $hh:$mm${if (label.isNotBlank()) " ($label)" else ""}.")
        } catch (e: Exception) {
            Pair(false, "Unable to set alarm: ${e.message ?: "No clock app handles SET_ALARM."}")
        }
    }

    fun openCamera(mode: String): Pair<Boolean, String> {
        val norm = mode.trim().lowercase()
        val action = if (norm.contains("video")) {
            MediaStore.INTENT_ACTION_VIDEO_CAMERA
        } else {
            MediaStore.INTENT_ACTION_STILL_IMAGE_CAMERA
        }
        return try {
            val intent = Intent(action).apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            context.startActivity(intent)
            Pair(true, if (norm.contains("video")) "Opened video camera." else "Opened camera.")
        } catch (_: Exception) {
            openAppWithResult("camera")
        }
    }

    fun youtubeSearch(query: String): Pair<Boolean, String> {
        val clean = query.trim()
        if (clean.isEmpty()) {
            return openAppWithResult("youtube")
        }
        val encoded = Uri.encode(clean)
        return try {
            val ytIntent = Intent(Intent.ACTION_SEARCH).apply {
                `package` = "com.google.android.youtube"
                putExtra("query", clean)
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            context.startActivity(ytIntent)
            Pair(true, "Searching YouTube for '$clean'.")
        } catch (_: Exception) {
            try {
                val webIntent = Intent(
                    Intent.ACTION_VIEW,
                    Uri.parse("https://www.youtube.com/results?search_query=$encoded")
                ).apply {
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                }
                context.startActivity(webIntent)
                Pair(true, "Opened YouTube search for '$clean'.")
            } catch (e: Exception) {
                Pair(false, "Could not search YouTube: ${e.message ?: "unknown error"}")
            }
        }
    }

    /**
     * Opens a WhatsApp chat composer with an optional pre-filled message.
     * SAFETY: Never auto-sends a message. The user or explicit confirmation gate must tap Send.
     */
    fun openWhatsAppChat(phone: String?, message: String?): Pair<Boolean, String> {
        val digits = (phone ?: "").replace(Regex("[^0-9]"), "")
        val msg = message?.trim().orEmpty()
        return try {
            val uri = when {
                digits.isNotEmpty() && msg.isNotEmpty() ->
                    Uri.parse("https://wa.me/$digits?text=${Uri.encode(msg)}")
                digits.isNotEmpty() ->
                    Uri.parse("https://wa.me/$digits")
                msg.isNotEmpty() ->
                    Uri.parse("whatsapp://send?text=${Uri.encode(msg)}")
                else ->
                    null
            }
            if (uri != null) {
                val intent = Intent(Intent.ACTION_VIEW, uri).apply {
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                }
                context.startActivity(intent)
                Pair(true, "Opened WhatsApp chat draft. Please review and tap Send yourself (auto-send is disabled for safety).")
            } else {
                openAppWithResult("whatsapp")
            }
        } catch (_: Exception) {
            openAppWithResult("whatsapp")
        }
    }

    fun openSettingsScreen(section: String): Pair<Boolean, String> {
        val norm = section.trim().lowercase()
        val action = when (norm) {
            "wifi", "wi-fi", "internet" -> Settings.ACTION_WIFI_SETTINGS
            "bluetooth", "bt" -> Settings.ACTION_BLUETOOTH_SETTINGS
            "display", "brightness", "screen" -> Settings.ACTION_DISPLAY_SETTINGS
            "sound", "audio", "volume" -> Settings.ACTION_SOUND_SETTINGS
            "battery", "power" -> Settings.ACTION_BATTERY_SAVER_SETTINGS
            "apps", "applications" -> Settings.ACTION_APPLICATION_SETTINGS
            "accessibility" -> Settings.ACTION_ACCESSIBILITY_SETTINGS
            "overlay" -> Settings.ACTION_MANAGE_OVERLAY_PERMISSION
            "notifications", "notification" -> if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                Settings.ACTION_APP_NOTIFICATION_SETTINGS
            } else {
                Settings.ACTION_APPLICATION_DETAILS_SETTINGS
            }
            "date", "time", "clock" -> Settings.ACTION_DATE_SETTINGS
            "storage" -> Settings.ACTION_INTERNAL_STORAGE_SETTINGS
            "location", "gps" -> Settings.ACTION_LOCATION_SOURCE_SETTINGS
            else -> Settings.ACTION_SETTINGS
        }
        return try {
            val intent = Intent(action).apply {
                if (action == Settings.ACTION_MANAGE_OVERLAY_PERMISSION || action == Settings.ACTION_APPLICATION_DETAILS_SETTINGS) {
                    data = Uri.parse("package:${context.packageName}")
                } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && action == Settings.ACTION_APP_NOTIFICATION_SETTINGS) {
                    putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName)
                }
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            context.startActivity(intent)
            Pair(true, "Opened ${if (norm.isBlank()) "Android" else norm} settings.")
        } catch (e: Exception) {
            Pair(false, "Unable to open '$section' settings: ${e.message ?: "unknown error"}")
        }
    }

    fun openNotificationsShade(): Pair<Boolean, String> {
        val service = ZoyaAccessibilityService.instance
            ?: return Pair(false, "Enable NEC Accessibility Service to pull down the notification shade.")
        val ok = service.performAction("notifications")
        return Pair(ok, if (ok) "Opened notification shade." else "Failed to open notification shade.")
    }
}
