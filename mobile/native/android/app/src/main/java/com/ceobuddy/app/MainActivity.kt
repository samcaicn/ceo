package com.ceobuddy.app

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.widget.ScrollView
import android.widget.TextView
import androidx.appcompat.app.AlertDialog
import androidx.appcompat.app.AppCompatActivity
import androidx.fragment.app.Fragment
import com.ceobuddy.app.databinding.ActivityMainBinding
import com.ceobuddy.app.ui.chat.ChatFragment
import com.ceobuddy.app.ui.hall.HallFragment
import com.ceobuddy.app.ui.mine.MineFragment

/**
 * 单 Activity + 底部三页（能力大厅 / 对话 / 我的）。详情独立 Activity（可带返回栈语义）。
 */
class MainActivity : AppCompatActivity() {

    private lateinit var binding: ActivityMainBinding

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        binding = ActivityMainBinding.inflate(layoutInflater)
        setContentView(binding.root)
        if (BuildConfig.DEBUG && savedInstanceState == null) showLastCrash()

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

    /** 调试产物专用：展示上次未捕获异常堆栈（见 App.installCrashCapture），正式包不含。 */
    private fun showLastCrash() {
        val prefs = getSharedPreferences("ceobuddy_state", Context.MODE_PRIVATE)
        val trace = prefs.getString("last_crash", null) ?: return
        prefs.edit().remove("last_crash").apply()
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
