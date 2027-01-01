package com.ceobuddy.app

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.widget.ScrollView
import android.widget.TextView
import android.widget.Toast
import androidx.appcompat.app.AlertDialog
import androidx.appcompat.app.AppCompatActivity
import androidx.fragment.app.Fragment
import androidx.lifecycle.lifecycleScope
import com.ceobuddy.app.databinding.ActivityMainBinding
import com.ceobuddy.app.ui.chat.ChatFragment
import com.ceobuddy.app.ui.hall.HallFragment
import com.ceobuddy.app.ui.mine.MineFragment
import com.ceobuddy.app.update.FeedArtifact
import com.ceobuddy.app.update.FeedApp
import com.ceobuddy.app.update.FeedUpdater
import kotlinx.coroutines.launch

/**
 * 单 Activity + 底部三页（能力大厅 / 对话 / 我的）。详情独立 Activity（可带返回栈语义）。
 */
class MainActivity : AppCompatActivity() {

    private lateinit var binding: ActivityMainBinding

    /** 已检出新版本、正等用户授予「安装未知应用」后继续自动安装（仅本次进程有效）。 */
    private var pendingApp: FeedApp? = null
    private var pendingArtifact: FeedArtifact? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        binding = ActivityMainBinding.inflate(layoutInflater)
        setContentView(binding.root)
        if (savedInstanceState == null) {
            // 诊断包：下次启动弹上次崩溃堆栈（取证用）。
            if (BuildConfig.CRASH_CAPTURE) showLastCrash()
            // 启动即自动检查热更，无需手动点「检查更新」；有新版直接弹确认框。
            autoCheckUpdate()
        }

        binding.bottomNav.setOnItemSelectedListener { item ->
            switchTab(item.itemId)
            true
        }

        if (savedInstanceState == null) {
            val openChat = intent?.getBooleanExtra(EXTRA_OPEN_CHAT, false) == true
            val capId = intent?.getStringExtra(EXTRA_CAPABILITY_ID)
            if (openChat) {
                binding.bottomNav.selectedItemId = R.id.nav_chat
                switchTab(R.id.nav_chat, capId)
            } else {
                switchTab(R.id.nav_hall)
            }
        }
    }

    override fun onResume() {
        super.onResume()
        val app = pendingApp ?: return
        val artifact = pendingArtifact ?: return
        val updater = FeedUpdater.get(this)
        if (!updater.canInstallPackages()) return
        pendingApp = null
        pendingArtifact = null
        Toast.makeText(this, R.string.update_state_downloading, Toast.LENGTH_SHORT).show()
        downloadAndInstall(app, artifact, updater)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        if (intent.getBooleanExtra(EXTRA_OPEN_CHAT, false)) {
            binding.bottomNav.selectedItemId = R.id.nav_chat
            switchTab(R.id.nav_chat, intent.getStringExtra(EXTRA_CAPABILITY_ID))
        }
    }

    private fun switchTab(itemId: Int, capabilityId: String? = null) {
        val fragment: Fragment = when (itemId) {
            R.id.nav_chat -> ChatFragment.newInstance(capabilityId)
            R.id.nav_mine -> MineFragment()
            else -> HallFragment()
        }
        supportFragmentManager.beginTransaction()
            .replace(R.id.nav_host, fragment)
            .commit()
    }

    /**
     * 启动即自动更新：检查到新版就直接下载并拉起安装器，无需任何点击
     * （已装过该版本则跳过；系统安装确认无法绕过）。
     * 「我的」页仍保留手动「检查更新」，可强制立即检查。
     */
    private fun autoCheckUpdate() {
        val updater = FeedUpdater.get(this)
        lifecycleScope.launch {
            val current = FeedUpdater.installedVersion(this@MainActivity)
            val result = updater.check(current)
            if (isFinishing || isDestroyed) return@launch
            val app = result.app ?: return@launch
            val artifact = result.artifact ?: return@launch
            if (!result.available || updater.installedVersionTag == app.version) {
                return@launch
            }
            // 没授权「安装未知应用」就先把授权页拉起来；用户开完开关回来由 onResume 续上。
            if (!updater.canInstallPackages()) {
                pendingApp = app
                pendingArtifact = artifact
                Toast.makeText(
                    this@MainActivity,
                    R.string.update_permission_message,
                    Toast.LENGTH_LONG,
                ).show()
                updater.requestInstallPermission(this@MainActivity)
                return@launch
            }
            // 启动即自动更新：有权限就直接下载并拉起安装器，全程无需点击；
            // 只有系统级安装确认那一下绕不过去（安卓对所有普通应用强制）。
            Toast.makeText(
                this@MainActivity,
                "发现新版本 ${app.version}，正在下载…",
                Toast.LENGTH_SHORT,
            ).show()
            downloadAndInstall(app, artifact, updater)
        }
    }

    private fun downloadAndInstall(app: FeedApp, artifact: FeedArtifact, updater: FeedUpdater) {
        lifecycleScope.launch {
            try {
                val apk = updater.download(artifact)
                if (!updater.canInstallPackages()) {
                    Toast.makeText(this@MainActivity, R.string.update_need_install_permission, Toast.LENGTH_LONG).show()
                    return@launch
                }
                val started = updater.install(apk)
                if (started) {
                    // 安装器已拉起；标记目标版本，避免本次开机前反复提示。
                    updater.installedVersionTag = app.version
                } else {
                    Toast.makeText(
                        this@MainActivity,
                        getString(R.string.update_failed, "无法拉起安装器"),
                        Toast.LENGTH_LONG,
                    ).show()
                }
            } catch (t: Throwable) {
                Toast.makeText(
                    this@MainActivity,
                    getString(R.string.update_failed, t.message ?: t.javaClass.simpleName),
                    Toast.LENGTH_LONG,
                ).show()
            }
        }
    }

    /** 诊断产物专用：展示上次未捕获异常堆栈（见 App.installCrashCapture），正式包不含。 */
    private fun showLastCrash() {
        val prefs = getSharedPreferences("ceobuddy_state", Context.MODE_PRIVATE)
        val trace = prefs.getString("last_crash", null) ?: return
        prefs.edit().remove("last_crash").apply()
        // 诊断包：堆栈同时上报云端，服务端可直接收真机日志；失败静默，不影响弹窗。
        if (BuildConfig.CRASH_CAPTURE) {
            lifecycleScope.launch { runCatching { App.get().repository.reportCrash(trace) } }
        }
        val text = TextView(this).apply {
            this.text = trace
            setTextIsSelectable(true)
            textSize = 12f
            setPadding(48, 32, 48, 0)
        }
        val scroll = ScrollView(this).apply { addView(text) }
        AlertDialog.Builder(this)
            .setTitle("上次运行发生崩溃")
            .setView(scroll)
            .setPositiveButton("复制") { _, _ ->
                val cm = getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                cm.setPrimaryClip(ClipData.newPlainText("crash", trace))
            }
            .setNegativeButton("关闭", null)
            .show()
    }

    companion object {
        private const val EXTRA_OPEN_CHAT = "open_chat"
        private const val EXTRA_CAPABILITY_ID = "capability_id"

        fun openChat(context: Context, capabilityId: String) {
            context.startActivity(
                Intent(context, MainActivity::class.java)
                    .addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
                    .putExtra(EXTRA_OPEN_CHAT, true)
                    .putExtra(EXTRA_CAPABILITY_ID, capabilityId),
            )
        }
    }
}
