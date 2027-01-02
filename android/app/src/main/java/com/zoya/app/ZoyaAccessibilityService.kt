package com.zoya.app

import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.GestureDescription
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Path
import android.graphics.Rect
import android.media.AudioManager
import android.os.Build
import android.os.Bundle
import android.os.SystemClock
import android.view.Display
import android.view.KeyEvent
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.security.MessageDigest
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/**
 * Android Accessibility Service for NEC.
 * - Structured screen snapshot (app, texts, clickable buttons, editable fields with bounds)
 * - Strictly excludes password fields so credentials are NEVER leaked
 * - Detects screen changes via deterministic screenHash + event timestamps
 * - Enforces in-code confirmation before sensitive actions (Send, Pay, Delete, Reset, etc.)
 * - Supports Android 11+ AccessibilityService.takeScreenshot() into app-private cache
 */
class ZoyaAccessibilityService : AccessibilityService() {

    companion object {
        @Volatile
        var instance: ZoyaAccessibilityService? = null
            private set

        @Volatile
        var lastEventPackage: String = ""
            private set

        @Volatile
        var lastScreenChangeAt: Long = 0L
            private set

        private val SENSITIVE_ACTION_KEYWORDS = listOf(
            "send", "pay now", "pay ₹", "pay rs", "pay $", "transfer", "buy now",
            "place order", "checkout", "confirm payment", "confirm purchase",
            "delete account", "delete all", "erase", "factory reset", "uninstall",
            "clear all", "bhejo", "bhej do"
        )

        private val MESSAGING_PACKAGES = setOf(
            "com.whatsapp",
            "com.whatsapp.w4b",
            "com.google.android.apps.messaging",
            "org.telegram.messenger",
            "com.instagram.android",
            "com.facebook.orca",
            "com.google.android.gm"
        )

        fun isRunning(): Boolean = instance != null

        fun isSensitiveLabel(rawLabel: String?): Boolean {
            if (rawLabel.isNullOrBlank()) return false
            val lower = rawLabel.trim().lowercase()
            return SENSITIVE_ACTION_KEYWORDS.any { keyword ->
                if (keyword == "send" || keyword == "transfer" || keyword == "erase" || keyword == "bhejo") {
                    Regex("\\b${Regex.escape(keyword)}\\b").containsMatchIn(lower)
                } else {
                    lower.contains(keyword)
                }
            }
        }

        fun performMediaKey(context: Context, action: String): Boolean {
            val audioManager = context.getSystemService(Context.AUDIO_SERVICE) as? AudioManager
                ?: return false

            val keyCode = when (action.lowercase()) {
                "play" -> KeyEvent.KEYCODE_MEDIA_PLAY
                "pause" -> KeyEvent.KEYCODE_MEDIA_PAUSE
                "next" -> KeyEvent.KEYCODE_MEDIA_NEXT
                "previous", "prev" -> KeyEvent.KEYCODE_MEDIA_PREVIOUS
                else -> KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE
            }

            val eventTime = SystemClock.uptimeMillis()
            val downEvent = KeyEvent(eventTime, eventTime, KeyEvent.ACTION_DOWN, keyCode, 0)
            val upEvent = KeyEvent(eventTime, eventTime, KeyEvent.ACTION_UP, keyCode, 0)
            audioManager.dispatchMediaKeyEvent(downEvent)
            audioManager.dispatchMediaKeyEvent(upEvent)
            return true
        }
    }

    override fun onServiceConnected() {
        super.onServiceConnected()
        instance = this
        lastScreenChangeAt = System.currentTimeMillis()
    }

    override fun onUnbind(intent: Intent?): Boolean {
        instance = null
        return super.onUnbind(intent)
    }

    override fun onAccessibilityEvent(event: AccessibilityEvent?) {
        if (event == null) return
        val pkg = event.packageName?.toString().orEmpty()
        if (pkg.isNotEmpty()) {
            lastEventPackage = pkg
        }
        when (event.eventType) {
            AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED,
            AccessibilityEvent.TYPE_WINDOW_CONTENT_CHANGED,
            AccessibilityEvent.TYPE_VIEW_SCROLLED,
            AccessibilityEvent.TYPE_VIEW_CLICKED -> {
                lastScreenChangeAt = System.currentTimeMillis()
            }
        }
    }

    override fun onInterrupt() {
        // System temporarily interrupted service
    }

    override fun onDestroy() {
        super.onDestroy()
        instance = null
    }

    private fun resolveAppLabel(pkgName: String): String {
        if (pkgName.isBlank()) return ""
        return try {
            val ai = packageManager.getApplicationInfo(pkgName, 0)
            packageManager.getApplicationLabel(ai)?.toString() ?: pkgName
        } catch (_: Exception) {
            pkgName
        }
    }

    private fun sha1Short(input: String): String {
        return try {
            val md = MessageDigest.getInstance("SHA-1")
            md.digest(input.toByteArray(Charsets.UTF_8))
                .joinToString("") { "%02x".format(it) }
                .take(12)
        } catch (_: Exception) {
            input.hashCode().toString()
        }
    }

    private fun rectToJson(rect: Rect, width: Float, height: Float): JSONObject {
        val cxPct = ((rect.exactCenterX() / width) * 100.0).coerceIn(0.0, 100.0)
        val cyPct = ((rect.exactCenterY() / height) * 100.0).coerceIn(0.0, 100.0)
        return JSONObject().apply {
            put("xPercent", Math.round(cxPct * 10.0) / 10.0)
            put("yPercent", Math.round(cyPct * 10.0) / 10.0)
            put("left", rect.left)
            put("top", rect.top)
            put("right", rect.right)
            put("bottom", rect.bottom)
        }
    }

    /**
     * Structured screen snapshot excluding ALL password fields.
     */
    fun extractActiveScreenSnapshot(): JSONObject {
        val snapshot = JSONObject()
        val rootNode = rootInActiveWindow
        if (rootNode == null) {
            snapshot.put("success", false)
            snapshot.put("error", "Unable to read active screen hierarchy.")
            snapshot.put("packageName", lastEventPackage)
            snapshot.put("appName", resolveAppLabel(lastEventPackage))
            snapshot.put("screenHash", "")
            snapshot.put("texts", JSONArray())
            snapshot.put("buttons", JSONArray())
            snapshot.put("fields", JSONArray())
            snapshot.put("timestamp", System.currentTimeMillis())
            return snapshot
        }

        val dm = resources.displayMetrics
        val width = dm.widthPixels.toFloat().coerceAtLeast(320f)
        val height = dm.heightPixels.toFloat().coerceAtLeast(480f)

        val pkgName = rootNode.packageName?.toString() ?: lastEventPackage
        val texts = JSONArray()
        val buttons = JSONArray()
        val fields = JSONArray()
        val seenTexts = LinkedHashSet<String>()
        val hashSeed = StringBuilder(pkgName)

        val queue = ArrayDeque<AccessibilityNodeInfo>()
        queue.add(rootNode)
        var visited = 0
        val maxNodes = 450

        while (queue.isNotEmpty() && visited < maxNodes) {
            val node = queue.removeFirst()
            visited++

            // STRICT PRIVACY: never inspect or leak password fields or their children
            if (node.isPassword) {
                hashSeed.append("|PWD")
                continue
            }

            val rawText = node.text?.toString()?.trim().orEmpty()
            val rawDesc = node.contentDescription?.toString()?.trim().orEmpty()
            val rawHint = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                node.hintText?.toString()?.trim().orEmpty()
            } else ""

            val rect = Rect()
            node.getBoundsInScreen(rect)
            val isVisible = node.isVisibleToUser && !rect.isEmpty

            if (isVisible) {
                val primary = rawText.ifEmpty { rawDesc }.ifEmpty { rawHint }
                if (primary.isNotEmpty()) {
                    val clipped = primary.take(120)
                    if (texts.length() < 60 && seenTexts.add(clipped)) {
                        texts.put(clipped)
                    }
                    hashSeed.append("|").append(clipped.take(28)).append(":").append(rect.centerY() / 32)
                }

                if (node.isEditable && fields.length() < 20) {
                    fields.put(
                        JSONObject().apply {
                            put("hint", rawHint.take(60))
                            put("label", rawDesc.take(60))
                            put("text", rawText.take(100))
                            put("focused", node.isFocused)
                            put("bounds", rectToJson(rect, width, height))
                        }
                    )
                } else if (node.isClickable && buttons.length() < 35) {
                    val btnLabel = rawText.ifEmpty { rawDesc }
                    if (btnLabel.isNotEmpty()) {
                        buttons.put(
                            JSONObject().apply {
                                put("text", btnLabel.take(60))
                                if (rawDesc.isNotEmpty() && rawDesc != rawText) {
                                    put("description", rawDesc.take(60))
                                }
                                put("sensitive", isSensitiveLabel(btnLabel))
                                put("bounds", rectToJson(rect, width, height))
                            }
                        )
                    }
                }
            }

            for (i in 0 until node.childCount) {
                node.getChild(i)?.let { queue.addLast(it) }
            }
        }

        snapshot.put("success", true)
        snapshot.put("packageName", pkgName)
        snapshot.put("appName", resolveAppLabel(pkgName))
        snapshot.put("screenHash", sha1Short(hashSeed.toString()))
        snapshot.put("lastScreenChangeAt", lastScreenChangeAt)
        snapshot.put("texts", texts)
        snapshot.put("buttons", buttons)
        snapshot.put("fields", fields)
        snapshot.put("timestamp", System.currentTimeMillis())
        return snapshot
    }

    /**
     * Reads safe visible text from the active window hierarchy (password fields excluded).
     */
    fun extractActiveScreenText(): String {
        val snap = extractActiveScreenSnapshot()
        if (!snap.optBoolean("success", false)) {
            return snap.optString("error", "Unable to read active screen.")
        }
        val appName = snap.optString("appName", "")
        val pkgName = snap.optString("packageName", "")
        val texts = snap.optJSONArray("texts") ?: JSONArray()
        val sb = StringBuilder()
        if (appName.isNotBlank() || pkgName.isNotBlank()) {
            sb.append("App: ").append(appName.ifBlank { pkgName }).append("\n")
        }
        for (i in 0 until texts.length()) {
            sb.append(texts.optString(i)).append("\n")
        }
        return if (texts.length() == 0) {
            "App: ${appName.ifBlank { pkgName }} (no readable text found on screen)."
        } else {
            sb.toString().trim()
        }
    }

    /**
     * Captures a screenshot on Android 11+ (API 30) using AccessibilityService.takeScreenshot().
     * Saved privately inside app cacheDir (never exposed publicly).
     */
    fun captureScreenshotSync(timeoutMs: Long = 4500L): Pair<Boolean, JSONObject> {
        val meta = JSONObject()
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) {
            meta.put("error", "Screenshot requires Android 11 (API 30) or higher.")
            return Pair(false, meta)
        }

        val latch = CountDownLatch(1)
        var ok = false
        var errorMsg = "Screenshot timed out."
        var savedFile = ""
        var width = 0
        var height = 0

        try {
            takeScreenshot(
                Display.DEFAULT_DISPLAY,
                mainExecutor,
                object : TakeScreenshotCallback {
                    override fun onSuccess(screenshot: ScreenshotResult) {
                        try {
                            val hwBuffer = screenshot.hardwareBuffer
                            val colorSpace = screenshot.colorSpace
                            val hwBitmap = Bitmap.wrapHardwareBuffer(hwBuffer, colorSpace)
                            if (hwBitmap != null) {
                                val softBitmap = hwBitmap.copy(Bitmap.Config.ARGB_8888, false)
                                val outFile = File(cacheDir, "nec_last_screenshot.jpg")
                                FileOutputStream(outFile).use { fos ->
                                    softBitmap.compress(Bitmap.CompressFormat.JPEG, 82, fos)
                                }
                                width = softBitmap.width
                                height = softBitmap.height
                                savedFile = outFile.name
                                softBitmap.recycle()
                                hwBitmap.recycle()
                                ok = true
                            } else {
                                errorMsg = "Could not decode screenshot buffer."
                            }
                            hwBuffer.close()
                        } catch (e: Exception) {
                            errorMsg = "Screenshot save failed: ${e.message}"
                        } finally {
                            latch.countDown()
                        }
                    }

                    override fun onFailure(errorCode: Int) {
                        errorMsg = "Android screenshot failed (code $errorCode). Screen may be protected (FLAG_SECURE)."
                        latch.countDown()
                    }
                }
            )
            latch.await(timeoutMs, TimeUnit.MILLISECONDS)
        } catch (e: Exception) {
            errorMsg = "Screenshot unavailable: ${e.message}"
        }

        if (ok) {
            meta.put("success", true)
            meta.put("fileName", savedFile)
            meta.put("width", width)
            meta.put("height", height)
            meta.put("message", "Screenshot captured privately ($width x $height).")
            return Pair(true, meta)
        }

        meta.put("success", false)
        meta.put("error", errorMsg)
        return Pair(false, meta)
    }

    /**
     * Performs standard global navigation or text-based node click with confirmation check.
     */
    fun performAction(actionName: String, targetText: String? = null, confirmed: Boolean = false): Boolean {
        return when (actionName.lowercase()) {
            "back" -> performGlobalAction(GLOBAL_ACTION_BACK)
            "home" -> performGlobalAction(GLOBAL_ACTION_HOME)
            "recents", "recent_apps" -> performGlobalAction(GLOBAL_ACTION_RECENTS)
            "notifications" -> performGlobalAction(GLOBAL_ACTION_NOTIFICATIONS)
            "quick_settings" -> performGlobalAction(GLOBAL_ACTION_QUICK_SETTINGS)
            "lock_screen" -> if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                performGlobalAction(GLOBAL_ACTION_LOCK_SCREEN)
            } else false
            "click_text", "tap" -> {
                if (!targetText.isNullOrBlank()) {
                    clickNodeWithText(targetText, confirmed).first
                } else false
            }
            else -> false
        }
    }

    private fun findMatchingNode(root: AccessibilityNodeInfo, target: String, editableOnly: Boolean = false): AccessibilityNodeInfo? {
        val cleanTarget = target.trim().lowercase()
        if (cleanTarget.isEmpty() && !editableOnly) return null

        val queue = ArrayDeque<AccessibilityNodeInfo>()
        queue.add(root)
        var fallbackMatch: AccessibilityNodeInfo? = null
        var bestExact: AccessibilityNodeInfo? = null

        while (queue.isNotEmpty()) {
            val node = queue.removeFirst()
            if (node.isPassword) continue

            val text = node.text?.toString()?.trim()?.lowercase() ?: ""
            val desc = node.contentDescription?.toString()?.trim()?.lowercase() ?: ""
            val hint = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                node.hintText?.toString()?.trim()?.lowercase() ?: ""
            } else ""

            if (editableOnly) {
                if (node.isEditable && node.isVisibleToUser) {
                    if (cleanTarget.isEmpty()) return node
                    if (text.contains(cleanTarget) || desc.contains(cleanTarget) || hint.contains(cleanTarget)) {
                        return node
                    }
                    if (fallbackMatch == null) fallbackMatch = node
                }
            } else if (node.isVisibleToUser) {
                if (text == cleanTarget || desc == cleanTarget || hint == cleanTarget) {
                    if (node.isClickable) return node
                    if (bestExact == null) bestExact = node
                } else if (text.contains(cleanTarget) || desc.contains(cleanTarget) || hint.contains(cleanTarget)) {
                    if (fallbackMatch == null || (!fallbackMatch.isClickable && node.isClickable)) {
                        fallbackMatch = node
                    }
                }
            }

            for (i in 0 until node.childCount) {
                node.getChild(i)?.let { queue.addLast(it) }
            }
        }
        return bestExact ?: fallbackMatch
    }

    private fun findSensitiveButtonAtCoords(x: Float, y: Float): String? {
        val root = rootInActiveWindow ?: return null
        val queue = ArrayDeque<AccessibilityNodeInfo>()
        queue.add(root)
        val rect = Rect()
        while (queue.isNotEmpty()) {
            val node = queue.removeFirst()
            if (node.isPassword) continue
            if (node.isVisibleToUser && node.isClickable) {
                node.getBoundsInScreen(rect)
                if (rect.contains(x.toInt(), y.toInt())) {
                    val label = (node.text ?: node.contentDescription)?.toString().orEmpty()
                    if (isSensitiveLabel(label)) {
                        return label
                    }
                }
            }
            for (i in 0 until node.childCount) {
                node.getChild(i)?.let { queue.addLast(it) }
            }
        }
        return null
    }

    private fun clickNodeWithText(target: String, confirmed: Boolean = false): Pair<Boolean, String> {
        val rootNode = rootInActiveWindow ?: return Pair(false, "Unable to read active screen.")
        val node = findMatchingNode(rootNode, target, editableOnly = false)
            ?: return Pair(false, "Target '$target' not found on screen.")

        val resolvedLabel = (node.text ?: node.contentDescription ?: target).toString().trim()

        // IN-CODE SAFETY GATE: enforce explicit confirmation before tapping Send/Pay/Delete/etc.
        if (!confirmed && (isSensitiveLabel(target) || isSensitiveLabel(resolvedLabel))) {
            return Pair(
                false,
                "CONFIRMATION_REQUIRED: Tapping '$resolvedLabel' requires explicit confirmation from the user first."
            )
        }

        val rect = Rect()
        node.getBoundsInScreen(rect)
        if (!rect.isEmpty) {
            ZoyaScreenPointer.getInstance(this).showTap(rect.exactCenterX(), rect.exactCenterY(), resolvedLabel.take(16))
        }

        if (node.isClickable && node.performAction(AccessibilityNodeInfo.ACTION_CLICK)) {
            return Pair(true, "Tapped $resolvedLabel")
        }

        var parent = node.parent
        while (parent != null) {
            if (parent.isClickable && parent.performAction(AccessibilityNodeInfo.ACTION_CLICK)) {
                return Pair(true, "Tapped $resolvedLabel")
            }
            parent = parent.parent
        }

        if (!rect.isEmpty) {
            val ok = performTapAt(rect.exactCenterX(), rect.exactCenterY())
            return Pair(ok, if (ok) "Tapped $resolvedLabel" else "Failed to tap $resolvedLabel")
        }
        return Pair(false, "Target '$resolvedLabel' is not clickable.")
    }

    fun typeTextInFocusedOrTarget(
        text: String,
        targetText: String? = null,
        submit: Boolean = false,
        confirmed: Boolean = false
    ): Pair<Boolean, String> {
        val rootNode = rootInActiveWindow ?: return Pair(false, "Unable to read active screen.")
        var inputNode: AccessibilityNodeInfo? = rootNode.findFocus(AccessibilityNodeInfo.FOCUS_INPUT)
        if (inputNode == null || !inputNode.isEditable || !targetText.isNullOrBlank()) {
            val matched = findMatchingNode(rootNode, targetText ?: "", editableOnly = true)
            if (matched != null) {
                inputNode = matched
            }
        }
        if (inputNode == null) return Pair(false, "No editable input field found on screen.")
        if (inputNode.isPassword) {
            return Pair(false, "Refusing to type into a password field for security.")
        }

        val rect = Rect()
        inputNode.getBoundsInScreen(rect)
        if (!rect.isEmpty) {
            ZoyaScreenPointer.getInstance(this).showAction(rect.exactCenterX(), rect.exactCenterY(), "Type")
        }

        inputNode.performAction(AccessibilityNodeInfo.ACTION_CLICK)
        inputNode.performAction(AccessibilityNodeInfo.ACTION_FOCUS)

        val args = Bundle().apply {
            putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, text)
        }
        var typed = inputNode.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args)
        if (!typed) {
            val cm = getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager
            cm?.setPrimaryClip(ClipData.newPlainText("NEC Input", text))
            typed = inputNode.performAction(AccessibilityNodeInfo.ACTION_PASTE)
        }

        if (!typed) {
            return Pair(false, "Failed to enter text into input field.")
        }

        if (submit) {
            val currentPkg = rootNode.packageName?.toString().orEmpty()
            val isMessaging = MESSAGING_PACKAGES.contains(currentPkg)
            if (isMessaging && !confirmed) {
                return Pair(
                    false,
                    "CONFIRMATION_REQUIRED: Text typed, but sending inside '$currentPkg' requires user confirmation first."
                )
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                val imeOk = inputNode.performAction(AccessibilityNodeInfo.AccessibilityAction.ACTION_IME_ENTER.id)
                if (!imeOk && confirmed) {
                    clickNodeWithText("Send", confirmed = true)
                }
            } else if (confirmed) {
                clickNodeWithText("Send", confirmed = true)
            } else {
                clickNodeWithText("Search", confirmed = false)
            }
        }
        return Pair(true, "Typed text on screen")
    }

    fun performTapAt(x: Float, y: Float): Boolean {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.N) return false
        val path = Path().apply { moveTo(x, y) }
        val stroke = GestureDescription.StrokeDescription(path, 0, 55)
        val gesture = GestureDescription.Builder().addStroke(stroke).build()
        return dispatchGesture(gesture, null, null)
    }

    fun performDoubleTapAt(x: Float, y: Float): Boolean {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.N) return false
        val p1 = Path().apply { moveTo(x, y) }
        val p2 = Path().apply { moveTo(x, y) }
        val s1 = GestureDescription.StrokeDescription(p1, 0, 45)
        val s2 = GestureDescription.StrokeDescription(p2, 110, 45)
        val gesture = GestureDescription.Builder().addStroke(s1).addStroke(s2).build()
        return dispatchGesture(gesture, null, null)
    }

    fun performLongPressAt(x: Float, y: Float): Boolean {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.N) return false
        val path = Path().apply { moveTo(x, y) }
        val stroke = GestureDescription.StrokeDescription(path, 0, 620)
        val gesture = GestureDescription.Builder().addStroke(stroke).build()
        return dispatchGesture(gesture, null, null)
    }

    fun performSwipe(startX: Float, startY: Float, endX: Float, endY: Float, durationMs: Long = 320L): Boolean {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.N) return false
        val path = Path().apply {
            moveTo(startX, startY)
            lineTo(endX, endY)
        }
        val stroke = GestureDescription.StrokeDescription(path, 0, durationMs)
        val gesture = GestureDescription.Builder().addStroke(stroke).build()
        return dispatchGesture(gesture, null, null)
    }

    fun executeScreenCommand(
        action: String,
        targetText: String? = null,
        text: String? = null,
        direction: String? = null,
        xPercent: Double = -1.0,
        yPercent: Double = -1.0,
        submit: Boolean = false,
        confirmed: Boolean = false
    ): Pair<Boolean, String> {
        val dm = resources.displayMetrics
        val width = dm.widthPixels.toFloat().coerceAtLeast(320f)
        val height = dm.heightPixels.toFloat().coerceAtLeast(480f)
        val pointer = ZoyaScreenPointer.getInstance(this)
        val norm = action.trim().lowercase()

        val hasCoords = xPercent >= 0.0 && yPercent >= 0.0
        val coordX = if (hasCoords) ((xPercent.coerceIn(2.0, 98.0) / 100.0) * width).toFloat() else width * 0.5f
        val coordY = if (hasCoords) ((yPercent.coerceIn(2.0, 98.0) / 100.0) * height).toFloat() else height * 0.5f

        return when (norm) {
            "hide_pointer", "hide" -> {
                pointer.hide()
                Pair(true, "Screen pointer hidden")
            }
            "play", "pause", "next", "previous", "prev" -> {
                pointer.showAction(width * 0.5f, height * 0.5f, norm.replaceFirstChar { it.uppercase() })
                val ok = performMediaKey(this, norm)
                Pair(ok, if (ok) "Media $norm dispatched" else "Media $norm failed")
            }
            "back", "home", "recents", "notifications", "quick_settings" -> {
                val py = if (norm == "notifications") height * 0.12f else height * 0.9f
                pointer.showAction(width * 0.5f, py, norm.replaceFirstChar { it.uppercase() })
                val ok = performAction(norm, targetText, confirmed)
                Pair(ok, if (ok) "Executed $norm" else "Failed to execute $norm")
            }
            "swipe", "scroll" -> {
                val dir = (direction ?: "down").lowercase()
                val startX = if (hasCoords) coordX else width * 0.5f
                val startY = if (hasCoords) coordY else height * 0.58f
                var endX = startX
                var endY = startY
                val dx = width * 0.36f
                val dy = height * 0.32f
                when (dir) {
                    "down" -> endY = (startY - dy).coerceAtLeast(100f)
                    "up" -> endY = (startY + dy).coerceAtMost(height - 100f)
                    "left" -> endX = (startX - dx).coerceAtLeast(40f)
                    "right" -> endX = (startX + dx).coerceAtMost(width - 40f)
                }
                pointer.showSwipe(startX, startY, endX, endY, "Swipe $dir")
                val ok = performSwipe(startX, startY, endX, endY)
                Pair(ok, if (ok) "Swiped $dir" else "Swipe $dir failed")
            }
            "type" -> {
                typeTextInFocusedOrTarget(text ?: "", targetText, submit, confirmed)
            }
            "double_tap" -> {
                if (!confirmed) {
                    val sensitive = findSensitiveButtonAtCoords(coordX, coordY)
                    if (sensitive != null) {
                        return Pair(false, "CONFIRMATION_REQUIRED: Tapping '$sensitive' requires user confirmation first.")
                    }
                }
                pointer.showTap(coordX, coordY, "Double Tap")
                val ok = performDoubleTapAt(coordX, coordY)
                Pair(ok, if (ok) "Double tapped" else "Double tap failed")
            }
            "long_press" -> {
                pointer.showTap(coordX, coordY, "Hold")
                val ok = performLongPressAt(coordX, coordY)
                Pair(ok, if (ok) "Long pressed" else "Long press failed")
            }
            else -> {
                if (!targetText.isNullOrBlank()) {
                    val clicked = clickNodeWithText(targetText, confirmed)
                    if (clicked.first || clicked.second.startsWith("CONFIRMATION_REQUIRED:")) {
                        return clicked
                    }
                }
                if (hasCoords) {
                    if (!confirmed) {
                        val sensitive = findSensitiveButtonAtCoords(coordX, coordY)
                        if (sensitive != null) {
                            return Pair(false, "CONFIRMATION_REQUIRED: Tapping '$sensitive' requires user confirmation first.")
                        }
                    }
                    pointer.showTap(coordX, coordY, targetText?.take(16) ?: "Tap")
                    val ok = performTapAt(coordX, coordY)
                    Pair(ok, if (ok) "Tapped screen coordinates" else "Tap failed")
                } else {
                    Pair(false, "Target '${targetText ?: "unknown"}' not found on screen")
                }
            }
        }
    }
}
