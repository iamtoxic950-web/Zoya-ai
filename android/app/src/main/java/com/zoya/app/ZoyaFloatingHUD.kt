package com.zoya.app

import android.content.Context
import android.content.Intent
import android.graphics.PixelFormat
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.transition.AutoTransition
import android.transition.TransitionManager
import android.view.Gravity
import android.view.LayoutInflater
import android.view.MotionEvent
import android.view.View
import android.view.ViewConfiguration
import android.view.ViewGroup
import android.view.WindowManager
import android.view.animation.DecelerateInterpolator
import android.widget.Button
import android.widget.ProgressBar
import android.widget.TextView
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import kotlin.math.abs

/**
 * Native Android Dynamic Island-style Floating HUD for NEC.
 * Pure black (#000000), borderless, white/silver text & progress bar, NEC ringed-planet mark.
 * Live states: Listening, Thinking, Executing, Speaking, Done, Failed, Ready.
 * Thread-safe on the main Looper with proper drag vs tap separation and clamped bounds.
 */
class ZoyaFloatingHUD(private val context: Context) {

    private val windowManager: WindowManager =
        context.getSystemService(Context.WINDOW_SERVICE) as WindowManager
    private val mainHandler = Handler(Looper.getMainLooper())
    private val touchSlop: Int = ViewConfiguration.get(context).scaledTouchSlop

    private var floatingView: View? = null
    private var windowParams: WindowManager.LayoutParams? = null
    private var isExpanded = false
    private val timeFormatter = SimpleDateFormat("HH:mm", Locale.getDefault())

    companion object {
        @Volatile
        private var instance: ZoyaFloatingHUD? = null

        fun getInstance(context: Context): ZoyaFloatingHUD {
            return instance ?: synchronized(this) {
                instance ?: ZoyaFloatingHUD(context.applicationContext).also { instance = it }
            }
        }

        fun hasOverlayPermission(context: Context): Boolean {
            return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                Settings.canDrawOverlays(context)
            } else {
                true
            }
        }
    }

    fun isShowing(): Boolean = floatingView != null

    private fun getDefaultTopOffsetPx(): Int {
        val resourceId = context.resources.getIdentifier("status_bar_height", "dimen", "android")
        val statusBarPx = if (resourceId > 0) context.resources.getDimensionPixelSize(resourceId) else 0
        val density = context.resources.displayMetrics.density
        return (statusBarPx + (6 * density).toInt()).coerceAtLeast((16 * density).toInt())
    }

    private fun currentTimeLabel(): String {
        return try {
            timeFormatter.format(Date())
        } catch (_: Exception) {
            ""
        }
    }

    fun show(initialStatus: String = "Ready"): Boolean {
        if (!hasOverlayPermission(context)) return false
        var added = false
        val runnable = Runnable {
            if (floatingView != null) {
                updateStateInternal(
                    stateName = "ready",
                    title = "NEC",
                    subtitle = "Neural Executive Core",
                    body = initialStatus,
                    meta = currentTimeLabel(),
                    progress = -1,
                    indeterminate = false
                )
                added = true
                return@Runnable
            }
            added = attachOverlay(initialStatus)
        }

        if (Looper.myLooper() == Looper.getMainLooper()) {
            runnable.run()
            return added
        } else {
            val latch = java.util.concurrent.CountDownLatch(1)
            mainHandler.post {
                try {
                    runnable.run()
                } finally {
                    latch.countDown()
                }
            }
            return try {
                latch.await(1500, java.util.concurrent.TimeUnit.MILLISECONDS)
                floatingView != null
            } catch (_: Exception) {
                false
            }
        }
    }

    private fun attachOverlay(initialStatus: String): Boolean {
        if (!hasOverlayPermission(context)) return false

        val layoutType = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY
        } else {
            @Suppress("DEPRECATION")
            WindowManager.LayoutParams.TYPE_PHONE
        }

        val screenHeight = context.resources.displayMetrics.heightPixels.coerceAtLeast(800)
        val screenWidth = context.resources.displayMetrics.widthPixels.coerceAtLeast(360)
        val cardMaxWidth = (screenWidth * 0.92f).toInt().coerceAtMost((340 * context.resources.displayMetrics.density).toInt())

        val params = WindowManager.LayoutParams(
            WindowManager.LayoutParams.WRAP_CONTENT,
            WindowManager.LayoutParams.WRAP_CONTENT,
            layoutType,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
                WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN,
            PixelFormat.TRANSLUCENT
        ).apply {
            gravity = Gravity.TOP or Gravity.CENTER_HORIZONTAL
            x = 0
            y = getDefaultTopOffsetPx()
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                layoutInDisplayCutoutMode =
                    WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES
            }
        }

        val inflater = LayoutInflater.from(context)
        val view = inflater.inflate(R.layout.floating_hud_notch, null)
        view.alpha = 0f
        view.scaleX = 0.94f
        view.scaleY = 0.94f

        val expandedPanel = view.findViewById<View>(R.id.zoyaExpandedPanel)
        expandedPanel.layoutParams = expandedPanel.layoutParams.apply {
            width = cardMaxWidth
        }

        val pillContainer = view.findViewById<View>(R.id.zoyaPillContainer)
        val pillText = view.findViewById<TextView>(R.id.zoyaPillText)
        val pillMeta = view.findViewById<TextView>(R.id.zoyaPillMeta)
        val closeBtn = view.findViewById<TextView>(R.id.zoyaCloseBtn)
        val collapseBtn = view.findViewById<Button>(R.id.zoyaCollapseBtn)
        val openAppBtn = view.findViewById<Button>(R.id.zoyaOpenAppBtn)
        val expandedBody = view.findViewById<TextView>(R.id.zoyaExpandedBody)
        val expandedMeta = view.findViewById<TextView>(R.id.zoyaExpandedMeta)

        pillText.text = if (initialStatus.isNotBlank()) initialStatus else "Ready"
        expandedBody.text = if (initialStatus.isNotBlank()) initialStatus else "Tap NEC to activate voice or send a command."
        val nowLabel = currentTimeLabel()
        pillMeta.text = nowLabel
        pillMeta.visibility = if (nowLabel.isNotEmpty()) View.VISIBLE else View.GONE
        expandedMeta.text = nowLabel

        closeBtn.setOnClickListener {
            hide()
        }

        collapseBtn.setOnClickListener {
            setExpanded(false)
        }

        openAppBtn.setOnClickListener {
            try {
                val launchIntent = context.packageManager.getLaunchIntentForPackage(context.packageName)?.apply {
                    flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP
                }
                if (launchIntent != null) {
                    context.startActivity(launchIntent)
                }
            } catch (_: Exception) {}
            setExpanded(false)
        }

        // Proper tap vs vertical drag separation so dragging never accidentally toggles the card
        var initialY = 0
        var initialTouchY = 0f
        var isDragging = false

        pillContainer.setOnTouchListener { _, event ->
            val currentParams = windowParams ?: return@setOnTouchListener false
            when (event.actionMasked) {
                MotionEvent.ACTION_DOWN -> {
                    initialY = currentParams.y
                    initialTouchY = event.rawY
                    isDragging = false
                    true
                }
                MotionEvent.ACTION_MOVE -> {
                    val deltaY = (event.rawY - initialTouchY)
                    if (!isDragging && abs(deltaY) > touchSlop) {
                        isDragging = true
                    }
                    if (isDragging) {
                        val maxY = (screenHeight * 0.78f).toInt()
                        val minY = (context.resources.displayMetrics.density * 8).toInt()
                        currentParams.y = (initialY + deltaY.toInt()).coerceIn(minY, maxY)
                        try {
                            windowManager.updateViewLayout(view, currentParams)
                        } catch (_: Exception) {}
                    }
                    true
                }
                MotionEvent.ACTION_UP -> {
                    if (!isDragging) {
                        setExpanded(!isExpanded)
                    }
                    isDragging = false
                    true
                }
                MotionEvent.ACTION_CANCEL -> {
                    isDragging = false
                    true
                }
                else -> false
            }
        }

        return try {
            windowManager.addView(view, params)
            floatingView = view
            windowParams = params
            view.animate()
                .alpha(1f)
                .scaleX(1f)
                .scaleY(1f)
                .setDuration(220L)
                .setInterpolator(DecelerateInterpolator())
                .start()
            true
        } catch (_: Exception) {
            floatingView = null
            windowParams = null
            false
        }
    }

    private fun setExpanded(expand: Boolean) {
        val root = floatingView as? ViewGroup ?: return
        val expandedPanel = root.findViewById<View>(R.id.zoyaExpandedPanel) ?: return
        if (isExpanded == expand && (expandedPanel.visibility == View.VISIBLE) == expand) return
        isExpanded = expand

        try {
            val transition = AutoTransition().apply {
                duration = 210L
                interpolator = DecelerateInterpolator()
            }
            TransitionManager.beginDelayedTransition(root, transition)
        } catch (_: Exception) {}

        if (expand) {
            expandedPanel.alpha = 0f
            expandedPanel.visibility = View.VISIBLE
            expandedPanel.animate().alpha(1f).setDuration(180L).start()
        } else {
            expandedPanel.animate()
                .alpha(0f)
                .setDuration(140L)
                .withEndAction {
                    if (!isExpanded) {
                        expandedPanel.visibility = View.GONE
                    }
                }
                .start()
        }
    }

    fun hide(): Boolean {
        val view = floatingView ?: return false
        mainHandler.post {
            val current = floatingView ?: return@post
            floatingView = null
            windowParams = null
            isExpanded = false
            current.animate()
                .alpha(0f)
                .scaleX(0.92f)
                .scaleY(0.92f)
                .setDuration(150L)
                .withEndAction {
                    try {
                        windowManager.removeView(current)
                    } catch (_: Exception) {}
                }
                .start()
        }
        return view != null
    }

    fun updateStatusText(text: String) {
        mainHandler.post {
            updateStateInternal(
                stateName = null,
                title = null,
                subtitle = null,
                body = text,
                meta = currentTimeLabel(),
                progress = -1,
                indeterminate = false
            )
        }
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
        mainHandler.post {
            val resolvedState = stateName?.trim()?.lowercase()?.takeIf { it.isNotEmpty() } ?: when {
                speaking -> "speaking"
                processing -> "thinking"
                listening -> "listening"
                else -> "ready"
            }

            val (pillLabel, cardTitle, defaultSubtitle, isIndeterminate, defaultProgress) = when (resolvedState) {
                "listening" -> StateDisplay("Listening", "Listening", "Speak naturally in English or Hinglish", true, 0)
                "thinking" -> StateDisplay("Thinking", "Thinking", "Planning response...", true, 0)
                "executing" -> StateDisplay("Executing", "Executing Task", "Running device action...", progress < 0, progress.coerceIn(0, 100))
                "speaking" -> StateDisplay("Speaking", "Speaking", "NEC voice active", false, 100)
                "done", "completed", "success" -> StateDisplay("Done", "Task Complete", "Completed successfully", false, 100)
                "failed", "error" -> StateDisplay("Failed", "Action Failed", "Review details below", false, 0)
                else -> StateDisplay("Ready", "NEC", "Neural Executive Core", false, 0)
            }

            val finalSubtitle = subtitle?.takeIf { it.isNotBlank() } ?: defaultSubtitle
            val finalBody = body?.takeIf { it.isNotBlank() }
                ?: status?.takeIf { it.isNotBlank() }
                ?: finalSubtitle
            val finalProgress = if (progress in 0..100) progress else defaultProgress

            updateStateInternal(
                stateName = resolvedState,
                title = cardTitle,
                subtitle = finalSubtitle,
                body = finalBody,
                meta = currentTimeLabel(),
                pillOverride = status?.takeIf { it.isNotBlank() && it.length <= 24 } ?: pillLabel,
                progress = finalProgress,
                indeterminate = if (progress in 0..100) false else isIndeterminate
            )
        }
    }

    private data class StateDisplay(
        val pillLabel: String,
        val cardTitle: String,
        val subtitle: String,
        val indeterminate: Boolean,
        val progress: Int
    )

    private fun updateStateInternal(
        stateName: String?,
        title: String?,
        subtitle: String?,
        body: String?,
        meta: String?,
        pillOverride: String? = null,
        progress: Int,
        indeterminate: Boolean
    ) {
        val view = floatingView ?: return
        val pillText = view.findViewById<TextView>(R.id.zoyaPillText)
        val pillMeta = view.findViewById<TextView>(R.id.zoyaPillMeta)
        val expandedTitle = view.findViewById<TextView>(R.id.zoyaExpandedTitle)
        val expandedSubtitle = view.findViewById<TextView>(R.id.zoyaExpandedSubtitle)
        val expandedBody = view.findViewById<TextView>(R.id.zoyaExpandedBody)
        val expandedMeta = view.findViewById<TextView>(R.id.zoyaExpandedMeta)
        val progressBar = view.findViewById<ProgressBar>(R.id.zoyaProgressBar)
        val orbDot = view.findViewById<View>(R.id.zoyaOrbIndicator)

        if (!pillOverride.isNullOrBlank()) {
            pillText.text = pillOverride
        } else if (!body.isNullOrBlank()) {
            pillText.text = if (body.length > 26) body.take(24) + "…" else body
        }

        if (!title.isNullOrBlank()) expandedTitle.text = title
        if (!subtitle.isNullOrBlank()) expandedSubtitle.text = subtitle
        if (!body.isNullOrBlank()) expandedBody.text = body

        val displayMeta = meta ?: currentTimeLabel()
        pillMeta.text = displayMeta
        pillMeta.visibility = if (displayMeta.isNotEmpty()) View.VISIBLE else View.GONE
        expandedMeta.text = when (stateName) {
            "done", "completed", "success" -> "Done · $displayMeta"
            "failed", "error" -> "Failed · $displayMeta"
            else -> displayMeta
        }

        progressBar.isIndeterminate = indeterminate
        if (!indeterminate && progress >= 0) {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
                progressBar.setProgress(progress.coerceIn(0, 100), true)
            } else {
                progressBar.progress = progress.coerceIn(0, 100)
            }
        }

        // Pure monochrome visual intensity for live status dot (no cyan/green)
        orbDot.alpha = when (stateName) {
            "listening", "thinking", "executing", "speaking" -> 1.0f
            "done" -> 0.85f
            "failed", "error" -> 0.45f
            else -> 0.6f
        }
    }
}
