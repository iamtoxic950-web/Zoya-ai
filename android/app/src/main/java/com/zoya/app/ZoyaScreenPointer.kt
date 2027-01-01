package com.zoya.app

import android.animation.ValueAnimator
import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.DashPathEffect
import android.graphics.Paint
import android.graphics.PixelFormat
import android.graphics.RectF
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.view.Gravity
import android.view.View
import android.view.WindowManager
import android.view.animation.DecelerateInterpolator

/**
 * Small, non-touch-blocking system-wide floating screen pointer for NEC.
 * Uses FLAG_NOT_TOUCHABLE so real Accessibility taps/swipes pass cleanly through
 * to any underlying Android app.
 */
class ZoyaScreenPointer(private val context: Context) {

    private val windowManager: WindowManager =
        context.getSystemService(Context.WINDOW_SERVICE) as WindowManager
    private val mainHandler = Handler(Looper.getMainLooper())

    private var pointerView: PointerOverlayView? = null
    private var moveAnimator: ValueAnimator? = null
    private var rippleAnimator: ValueAnimator? = null

    private var currentX: Float = 0f
    private var currentY: Float = 0f
    private var hasPosition = false

    private val hideRunnable = Runnable {
        hideInternal()
    }

    companion object {
        @Volatile
        private var instance: ZoyaScreenPointer? = null

        fun getInstance(context: Context): ZoyaScreenPointer {
            return instance ?: synchronized(this) {
                instance ?: ZoyaScreenPointer(context.applicationContext).also { instance = it }
            }
        }

        fun canDrawOverlay(context: Context): Boolean {
            return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                Settings.canDrawOverlays(context)
            } else {
                true
            }
        }
    }

    fun showTap(x: Float, y: Float, label: String = "Tap") {
        mainHandler.post {
            if (!ensureAttached()) return@post
            scheduleAutoHide(2200L)
            val startX = if (hasPosition) currentX else context.resources.displayMetrics.widthPixels / 2f
            val startY = if (hasPosition) currentY else context.resources.displayMetrics.heightPixels / 2f
            hasPosition = true
            pointerView?.setActionInfo(label, null, null, null, null)
            animateMove(startX, startY, x, y, 220L) {
                triggerRipple(x, y)
            }
        }
    }

    fun showSwipe(startX: Float, startY: Float, endX: Float, endY: Float, label: String = "Swipe") {
        mainHandler.post {
            if (!ensureAttached()) return@post
            scheduleAutoHide(2200L)
            hasPosition = true
            pointerView?.setActionInfo(label, startX, startY, endX, endY)
            triggerRipple(startX, startY)
            animateMove(startX, startY, endX, endY, 340L)
        }
    }

    fun showAction(x: Float, y: Float, label: String) {
        mainHandler.post {
            if (!ensureAttached()) return@post
            scheduleAutoHide(2200L)
            val startX = if (hasPosition) currentX else context.resources.displayMetrics.widthPixels / 2f
            val startY = if (hasPosition) currentY else context.resources.displayMetrics.heightPixels / 2f
            hasPosition = true
            pointerView?.setActionInfo(label, null, null, null, null)
            animateMove(startX, startY, x, y, 200L) {
                triggerRipple(x, y)
            }
        }
    }

    fun hide() {
        mainHandler.post {
            mainHandler.removeCallbacks(hideRunnable)
            hideInternal()
        }
    }

    private fun scheduleAutoHide(delayMs: Long) {
        mainHandler.removeCallbacks(hideRunnable)
        mainHandler.postDelayed(hideRunnable, delayMs)
    }

    private fun hideInternal() {
        moveAnimator?.cancel()
        rippleAnimator?.cancel()
        pointerView?.let { view ->
            try {
                windowManager.removeView(view)
            } catch (_: Exception) {}
            pointerView = null
        }
        hasPosition = false
    }

    private fun ensureAttached(): Boolean {
        if (!canDrawOverlay(context)) return false
        if (pointerView != null) return true

        val layoutType = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY
        } else {
            @Suppress("DEPRECATION")
            WindowManager.LayoutParams.TYPE_PHONE
        }

        val params = WindowManager.LayoutParams(
            WindowManager.LayoutParams.MATCH_PARENT,
            WindowManager.LayoutParams.MATCH_PARENT,
            layoutType,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
                WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE or
                WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN or
                WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS,
            PixelFormat.TRANSLUCENT
        ).apply {
            gravity = Gravity.TOP or Gravity.START
            x = 0
            y = 0
        }

        val view = PointerOverlayView(context)
        return try {
            windowManager.addView(view, params)
            pointerView = view
            true
        } catch (_: Exception) {
            pointerView = null
            false
        }
    }

    private fun animateMove(
        fromX: Float,
        fromY: Float,
        toX: Float,
        toY: Float,
        durationMs: Long,
        onComplete: (() -> Unit)? = null
    ) {
        moveAnimator?.cancel()
        currentX = fromX
        currentY = fromY
        pointerView?.setCursorPosition(fromX, fromY)

        moveAnimator = ValueAnimator.ofFloat(0f, 1f).apply {
            duration = durationMs
            interpolator = DecelerateInterpolator()
            addUpdateListener { anim ->
                val t = anim.animatedValue as Float
                currentX = fromX + (toX - fromX) * t
                currentY = fromY + (toY - fromY) * t
                pointerView?.setCursorPosition(currentX, currentY)
            }
            addListener(object : android.animation.AnimatorListenerAdapter() {
                override fun onAnimationEnd(animation: android.animation.Animator) {
                    onComplete?.invoke()
                }
            })
            start()
        }
    }

    private fun triggerRipple(x: Float, y: Float) {
        rippleAnimator?.cancel()
        pointerView?.setRipple(x, y, 0f)
        rippleAnimator = ValueAnimator.ofFloat(0f, 1f).apply {
            duration = 420L
            interpolator = DecelerateInterpolator()
            addUpdateListener { anim ->
                val progress = anim.animatedValue as Float
                pointerView?.setRipple(x, y, progress)
            }
            start()
        }
    }

    private class PointerOverlayView(context: Context) : View(context) {
        private val density = context.resources.displayMetrics.density

        private var cursorX = -100f
        private var cursorY = -100f
        private var rippleX = -100f
        private var rippleY = -100f
        private var rippleProgress = 1f

        private var swipeFromX: Float? = null
        private var swipeFromY: Float? = null
        private var swipeToX: Float? = null
        private var swipeToY: Float? = null
        private var actionLabel: String = ""

        private val haloPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.argb(65, 255, 255, 255)
            style = Paint.Style.FILL
        }

        private val dotPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.WHITE
            style = Paint.Style.FILL
        }

        private val borderPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.argb(210, 15, 23, 42)
            style = Paint.Style.STROKE
            strokeWidth = 1.6f * density
        }

        private val ripplePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.WHITE
            style = Paint.Style.STROKE
            strokeWidth = 1.8f * density
        }

        private val swipeLinePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.argb(145, 255, 255, 255)
            style = Paint.Style.STROKE
            strokeWidth = 2.0f * density
            strokeCap = Paint.Cap.ROUND
            pathEffect = DashPathEffect(floatArrayOf(6f * density, 6f * density), 0f)
        }

        private val pillBgPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.argb(200, 10, 10, 12)
            style = Paint.Style.FILL
        }

        private val pillStrokePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.argb(70, 255, 255, 255)
            style = Paint.Style.STROKE
            strokeWidth = 1f * density
        }

        private val labelPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.WHITE
            textSize = 10.5f * density
            textAlign = Paint.Align.CENTER
            isFakeBoldText = true
        }

        fun setCursorPosition(x: Float, y: Float) {
            cursorX = x
            cursorY = y
            invalidate()
        }

        fun setRipple(x: Float, y: Float, progress: Float) {
            rippleX = x
            rippleY = y
            rippleProgress = progress
            invalidate()
        }

        fun setActionInfo(label: String, fx: Float?, fy: Float?, tx: Float?, ty: Float?) {
            actionLabel = label.take(20)
            swipeFromX = fx
            swipeFromY = fy
            swipeToX = tx
            swipeToY = ty
            invalidate()
        }

        override fun onDraw(canvas: Canvas) {
            super.onDraw(canvas)
            if (cursorX < 0 || cursorY < 0) return

            // Draw swipe motion line if swiping
            val fx = swipeFromX
            val fy = swipeFromY
            val tx = swipeToX
            val ty = swipeToY
            if (fx != null && fy != null && tx != null && ty != null) {
                canvas.drawLine(fx, fy, tx, ty, swipeLinePaint)
            }

            // Draw ripple ring
            if (rippleProgress < 1f) {
                val alpha = ((1f - rippleProgress) * 210f).toInt().coerceIn(0, 255)
                ripplePaint.alpha = alpha
                val radius = (7f + rippleProgress * 22f) * density
                canvas.drawCircle(rippleX, rippleY, radius, ripplePaint)
            }

            // Small sleek circular pointer core (~7dp radius = 14dp wide)
            canvas.drawCircle(cursorX, cursorY, 11f * density, haloPaint)
            canvas.drawCircle(cursorX, cursorY, 6.5f * density, dotPaint)
            canvas.drawCircle(cursorX, cursorY, 6.5f * density, borderPaint)

            // Compact unobtrusive label pill right below cursor
            if (actionLabel.isNotBlank()) {
                val textWidth = labelPaint.measureText(actionLabel)
                val padX = 8f * density
                val boxHalfW = (textWidth / 2f) + padX
                val boxTop = cursorY + 14f * density
                val boxBottom = boxTop + 18f * density
                val rect = RectF(
                    cursorX - boxHalfW,
                    boxTop,
                    cursorX + boxHalfW,
                    boxBottom
                )
                val r = 6f * density
                canvas.drawRoundRect(rect, r, r, pillBgPaint)
                canvas.drawRoundRect(rect, r, r, pillStrokePaint)
                canvas.drawText(actionLabel, cursorX, boxBottom - 5.5f * density, labelPaint)
            }
        }
    }
}
