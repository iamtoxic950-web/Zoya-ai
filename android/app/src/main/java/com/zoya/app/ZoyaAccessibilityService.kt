package com.zoya.app

import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.GestureDescription
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.graphics.Path
import android.graphics.Rect
import android.media.AudioManager
import android.os.Build
import android.os.Bundle
import android.os.SystemClock
import android.view.KeyEvent
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo

/**
 * Android Accessibility Service for NEC.
 * Handles screen awareness, navigation actions, tap/swipe gestures,
 * text entry, and system-wide media playback with a visible voice pointer.
 */
class ZoyaAccessibilityService : AccessibilityService() {

    companion object {
        @Volatile
        var instance: ZoyaAccessibilityService? = null
            private set

        fun isRunning(): Boolean = instance != null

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
    }

    override fun onAccessibilityEvent(event: AccessibilityEvent?) {
        // Accessibility events monitored when active
    }

    override fun onInterrupt() {
        // Called when system interrupts the service
    }

    override fun onDestroy() {
        super.onDestroy()
        instance = null
    }

    /**
     * Reads all visible text from the active window hierarchy.
     */
    fun extractActiveScreenText(): String {
        val rootNode = rootInActiveWindow ?: return "Unable to read current screen hierarchy."
        val builder = StringBuilder()
        traverseNodeText(rootNode, builder)
        return if (builder.isBlank()) "No text found on active screen." else builder.toString().trim()
    }

    private fun traverseNodeText(node: AccessibilityNodeInfo?, builder: StringBuilder) {
        if (node == null) return

        val text = node.text
        if (!text.isNullOrBlank()) {
            builder.append(text).append("\n")
        }
        val desc = node.contentDescription
        if (!desc.isNullOrBlank() && desc != text) {
            builder.append("[").append(desc).append("]\n")
        }

        for (i in 0 until node.childCount) {
            traverseNodeText(node.getChild(i), builder)
        }
    }

    /**
     * Performs standard navigation or click actions.
     */
    fun performAction(actionName: String, targetText: String? = null): Boolean {
        return when (actionName.lowercase()) {
            "back" -> performGlobalAction(GLOBAL_ACTION_BACK)
            "home" -> performGlobalAction(GLOBAL_ACTION_HOME)
            "recents", "recent_apps" -> performGlobalAction(GLOBAL_ACTION_RECENTS)
            "notifications" -> performGlobalAction(GLOBAL_ACTION_NOTIFICATIONS)
            "quick_settings" -> performGlobalAction(GLOBAL_ACTION_QUICK_SETTINGS)
            "lock_screen" -> if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                performGlobalAction(GLOBAL_ACTION_LOCK_SCREEN)
            } else false
            "click_text", "tap" -> if (!targetText.isNullOrBlank()) clickNodeWithText(targetText) else false
            else -> false
        }
    }

    private fun findMatchingNode(root: AccessibilityNodeInfo, target: String, editableOnly: Boolean = false): AccessibilityNodeInfo? {
        val cleanTarget = target.trim().lowercase()
        if (cleanTarget.isEmpty() && !editableOnly) return null

        val queue = mutableListOf<AccessibilityNodeInfo>()
        queue.add(root)
        var fallbackMatch: AccessibilityNodeInfo? = null

        while (queue.isNotEmpty()) {
            val node = queue.removeAt(0)
            val text = node.text?.toString()?.trim()?.lowercase() ?: ""
            val desc = node.contentDescription?.toString()?.trim()?.lowercase() ?: ""
            val hint = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                node.hintText?.toString()?.trim()?.lowercase() ?: ""
            } else ""

            if (editableOnly) {
                if (node.isEditable) {
                    if (cleanTarget.isEmpty()) return node
                    if (text.contains(cleanTarget) || desc.contains(cleanTarget) || hint.contains(cleanTarget)) {
                        return node
                    }
                    if (fallbackMatch == null) fallbackMatch = node
                }
            } else {
                if (text == cleanTarget || desc == cleanTarget || hint == cleanTarget) {
                    return node
                }
                if (text.contains(cleanTarget) || desc.contains(cleanTarget) || hint.contains(cleanTarget)) {
                    if (fallbackMatch == null) fallbackMatch = node
                }
            }

            for (i in 0 until node.childCount) {
                node.getChild(i)?.let { queue.add(it) }
            }
        }
        return fallbackMatch
    }

    private fun clickNodeWithText(target: String): Boolean {
        val rootNode = rootInActiveWindow ?: return false
        val node = findMatchingNode(rootNode, target, editableOnly = false) ?: return false

        val rect = Rect()
        node.getBoundsInScreen(rect)
        if (!rect.isEmpty) {
            ZoyaScreenPointer.getInstance(this).showTap(rect.exactCenterX(), rect.exactCenterY(), target.take(16))
        }

        if (node.isClickable && node.performAction(AccessibilityNodeInfo.ACTION_CLICK)) {
            return true
        }

        var parent = node.parent
        while (parent != null) {
            if (parent.isClickable && parent.performAction(AccessibilityNodeInfo.ACTION_CLICK)) {
                return true
            }
            parent = parent.parent
        }

        if (!rect.isEmpty) {
            return performTapAt(rect.exactCenterX(), rect.exactCenterY())
        }
        return false
    }

    fun typeTextInFocusedOrTarget(text: String, targetText: String? = null, submit: Boolean = false): Boolean {
        val rootNode = rootInActiveWindow ?: return false
        var inputNode: AccessibilityNodeInfo? = rootNode.findFocus(AccessibilityNodeInfo.FOCUS_INPUT)
        if (inputNode == null || !inputNode.isEditable || !targetText.isNullOrBlank()) {
            val matched = findMatchingNode(rootNode, targetText ?: "", editableOnly = true)
            if (matched != null) {
                inputNode = matched
            }
        }
        if (inputNode == null) return false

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

        if (typed && submit) {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                inputNode.performAction(AccessibilityNodeInfo.AccessibilityAction.ACTION_IME_ENTER.id)
            } else {
                clickNodeWithText("Send") || clickNodeWithText("Search")
            }
        }
        return typed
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
        submit: Boolean = false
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
                Pair(ok, "Media $norm dispatched")
            }
            "back", "home", "recents", "notifications", "quick_settings" -> {
                val py = if (norm == "notifications") height * 0.12f else height * 0.9f
                pointer.showAction(width * 0.5f, py, norm.replaceFirstChar { it.uppercase() })
                val ok = performAction(norm, targetText)
                Pair(ok, "Executed $norm")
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
                Pair(ok, "Swiped $dir")
            }
            "type" -> {
                val ok = typeTextInFocusedOrTarget(text ?: "", targetText, submit)
                Pair(ok, if (ok) "Typed text on screen" else "No active input field found")
            }
            "double_tap" -> {
                pointer.showTap(coordX, coordY, "Double Tap")
                val ok = performDoubleTapAt(coordX, coordY)
                Pair(ok, "Double tapped")
            }
            "long_press" -> {
                pointer.showTap(coordX, coordY, "Hold")
                val ok = performLongPressAt(coordX, coordY)
                Pair(ok, "Long pressed")
            }
            else -> {
                if (!targetText.isNullOrBlank()) {
                    val clicked = clickNodeWithText(targetText)
                    if (clicked) {
                        return Pair(true, "Tapped $targetText")
                    }
                }
                if (hasCoords) {
                    pointer.showTap(coordX, coordY, targetText?.take(16) ?: "Tap")
                    val ok = performTapAt(coordX, coordY)
                    Pair(ok, "Tapped screen coordinates")
                } else {
                    Pair(false, "Target not found on screen")
                }
            }
        }
    }
}
