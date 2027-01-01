package com.ceobuddy.app.ui.share

import android.content.ActivityNotFoundException
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.view.View
import androidx.appcompat.app.AppCompatActivity
import androidx.lifecycle.lifecycleScope
import com.ceobuddy.app.App
import com.ceobuddy.app.R
import com.ceobuddy.app.data.MobileRepository
import com.ceobuddy.app.databinding.ActivityShareBinding
import com.ceobuddy.app.ui.bind.BindActivity
import com.google.android.material.snackbar.Snackbar
import kotlinx.coroutines.launch

/**
 * 分享邀请码子页：码不常驻「我的」，进来才生成（懒生成），7 天有效，可复制/微信/系统分享。
 * 有效期按本机单调时钟显示剩余时间；服务端 TTL 为 7 天（invite_links）。
 */
class ShareActivity : AppCompatActivity() {

    private lateinit var binding: ActivityShareBinding
    private val repo by lazy { App.get().repository }

    private val handler = Handler(Looper.getMainLooper())
    private var code: String = ""
    /** 到期的单调时钟时刻（elapsedRealtime），避免改系统时间影响展示。 */
    private var deadlineElapsed: Long = 0L

    private val ticker = object : Runnable {
        override fun run() {
            renderValidity()
            handler.postDelayed(this, TICK_MS)
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        binding = ActivityShareBinding.inflate(layoutInflater)
        setContentView(binding.root)

        binding.back.setOnClickListener { finish() }
        binding.gateBind.setOnClickListener { BindActivity.start(this) }
        binding.shareGenerate.setOnClickListener { generate() }
        binding.shareCopy.setOnClickListener { copyCode() }
        binding.shareWechat.setOnClickListener { shareWeChat() }
        binding.shareMore.setOnClickListener { shareMore() }
    }

    override fun onResume() {
        super.onResume()
        renderLoginState()
    }

    override fun onDestroy() {
        handler.removeCallbacks(ticker)
        super.onDestroy()
    }

    /** 未登录：只给「去绑定」；登录：懒生成一次并启动倒计时。 */
    private fun renderLoginState() {
        if (!repo.isLoggedIn) {
            binding.gateRoot.visibility = View.VISIBLE
            binding.shareGenerate.isEnabled = false
            code = ""
            binding.shareCodeValue.text = ""
            binding.shareValidity.text = ""
            renderChannels(false)
            handler.removeCallbacks(ticker)
            return
        }
        binding.gateRoot.visibility = View.GONE
        binding.shareGenerate.isEnabled = true
        if (code.isBlank()) generate() else {
            handler.removeCallbacks(ticker)
            handler.post(ticker)
        }
    }

    private fun generate() {
        if (!binding.shareGenerate.isEnabled) return
        binding.shareGenerate.isEnabled = false
        lifecycleScope.launch {
            when (val r = repo.generateShareCode()) {
                is MobileRepository.Outcome.Ok -> {
                    code = r.value
                    binding.shareCodeValue.text = code
                    deadlineElapsed = SystemClock.elapsedRealtime() + TTL_MS
                    binding.shareGenerate.setText(R.string.share_regenerate)
                    handler.removeCallbacks(ticker)
                    handler.post(ticker)
                }
                is MobileRepository.Outcome.Err -> showMessage(r.message)
            }
            if (isFinishing || isDestroyed) return@launch
            binding.shareGenerate.isEnabled = true
        }
    }

    private fun renderValidity() {
        if (code.isBlank()) return
        val remaining = deadlineElapsed - SystemClock.elapsedRealtime()
        if (remaining <= 0) {
            binding.shareValidity.text = getString(R.string.share_expired)
            binding.shareValidity.setTextColor(getColor(R.color.red))
            renderChannels(false)
            return
        }
        val days = (remaining / DAY_MS).toInt()
        val hours = ((remaining % DAY_MS) / HOUR_MS).toInt()
        val minutes = ((remaining % HOUR_MS) / MINUTE_MS).toInt()
        binding.shareValidity.text =
            getString(R.string.share_validity_prefix) +
                getString(R.string.share_validity_remaining, days, hours, minutes)
        binding.shareValidity.setTextColor(getColor(R.color.text_secondary))
        renderChannels(true)
    }

    private fun renderChannels(enabled: Boolean) {
        for (button in listOf(binding.shareCopy, binding.shareWechat, binding.shareMore)) {
            button.isEnabled = enabled
            button.alpha = if (enabled) 1f else 0.4f
        }
    }

    private fun shareText(): String = getString(R.string.share_text_body, code)

    private fun copyCode() {
        if (code.isBlank()) return
        val manager = getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
        manager.setPrimaryClip(ClipData.newPlainText("CEOBuddy", code))
        showMessage(getString(R.string.share_copy_ok))
    }

    private fun shareWeChat() {
        if (code.isBlank()) return
        val intent = Intent(Intent.ACTION_SEND).apply {
            type = "text/plain"
            putExtra(Intent.EXTRA_TEXT, shareText())
            setPackage(WECHAT_PACKAGE)
        }
        try {
            startActivity(intent)
        } catch (_: ActivityNotFoundException) {
            showMessage(getString(R.string.share_no_wechat))
            shareMore()
        }
    }

    private fun shareMore() {
        if (code.isBlank()) return
        val intent = Intent(Intent.ACTION_SEND).apply {
            type = "text/plain"
            putExtra(Intent.EXTRA_TEXT, shareText())
        }
        startActivity(Intent.createChooser(intent, getString(R.string.share_channel_title)))
    }

    private fun showMessage(message: String) {
        Snackbar.make(binding.root, message, Snackbar.LENGTH_SHORT).show()
    }

    companion object {
        /** 与后端 invite_links 默认 TTL 一致：7 天。 */
        private const val TTL_MS = 7L * 24 * 60 * 60 * 1000
        private const val DAY_MS = 24L * 60 * 60 * 1000
        private const val HOUR_MS = 60L * 60 * 1000
        private const val MINUTE_MS = 60L * 1000
        private const val TICK_MS = 30L * 1000
        private const val WECHAT_PACKAGE = "com.tencent.mm"

        fun start(context: Context) {
            context.startActivity(Intent(context, ShareActivity::class.java))
        }
    }
}
