package com.ceobuddy.app.ui.org

import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.widget.LinearLayout
import android.widget.TextView
import androidx.appcompat.app.AppCompatActivity
import androidx.lifecycle.lifecycleScope
import com.ceobuddy.app.App
import com.ceobuddy.app.R
import com.ceobuddy.app.data.BootstrapPayload
import com.ceobuddy.app.data.MobileRepository
import com.ceobuddy.app.data.Organization
import com.ceobuddy.app.databinding.ActivityOrgJoinBinding
import com.ceobuddy.app.ui.bind.BindActivity
import com.google.android.material.snackbar.Snackbar
import kotlinx.coroutines.launch

/**
 * 创建 / 加入企业子页。
 *
 * 输入别人分享的 8 位邀请码走这里（分享码的输入场景收口于此，不在「我的」常驻）。
 * 新建企业不在此实现：组织机制以 ceoSaas 主数据为唯一事实源，App 只引导去对话里说「创建组织」。
 * 「我的企业」列表支持点按切换当前组织（服务端写 members.current_tenant_id，端上不留第二份归属）。
 */
class OrgJoinActivity : AppCompatActivity() {

    private lateinit var binding: ActivityOrgJoinBinding
    private val repo by lazy { App.get().repository }
    private var payload: BootstrapPayload? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        binding = ActivityOrgJoinBinding.inflate(layoutInflater)
        setContentView(binding.root)

        binding.back.setOnClickListener { finish() }
        binding.orgJoinButton.setOnClickListener { join() }
        binding.orgGoBind.setOnClickListener { BindActivity.start(this) }
    }

    override fun onResume() {
        super.onResume()
        load()
    }

    private fun load() {
        lifecycleScope.launch {
            val data = runCatching { repo.bootstrap().payload }.getOrNull() ?: return@launch
            if (isFinishing || isDestroyed) return@launch
            payload = data
            renderGate()
            renderOrganizations(data)
        }
    }

    /** 与 H5 同口径：未绑定身份时先引导去绑定，不暴露组织与加入表单。 */
    private fun renderGate() {
        val loggedIn = repo.isLoggedIn
        binding.orgLoginGate.visibility = if (loggedIn) View.GONE else View.VISIBLE
        binding.orgGoBind.visibility = if (loggedIn) View.GONE else View.VISIBLE
        binding.joinCard.visibility = if (loggedIn) View.VISIBLE else View.GONE
        binding.orgCard.visibility = if (loggedIn) View.VISIBLE else View.GONE
    }

    private fun renderOrganizations(data: BootstrapPayload) {
        val orgs = data.organizations
        binding.orgList.removeAllViews()
        binding.orgEmpty.visibility = if (orgs.isEmpty()) View.VISIBLE else View.GONE
        orgs.forEach { org -> binding.orgList.addView(orgRow(org, org.id == data.currentOrgId)) }
    }

    private fun orgRow(org: Organization, current: Boolean): View {
        val row = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            minimumHeight = dp(48)
            setPadding(dp(4), dp(8), dp(4), dp(8))
            isClickable = true
            isFocusable = true
            setOnClickListener { switchOrg(org) }
        }
        val name = TextView(this).apply {
            layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f)
            text = buildString {
                append(org.name)
                if (org.role.isNotBlank()) append("（${org.role}）")
            }
            setTextColor(color(R.color.text_primary))
            textSize = 15f
        }
        val tag = TextView(this).apply {
            text = when {
                org.status == "applying" || org.status == "pending" -> getString(R.string.org_status_applying)
                current -> getString(R.string.org_tag_current)
                else -> ""
            }
            setTextColor(color(R.color.cyan))
            textSize = 12f
            setPadding(dp(10), 0, 0, 0)
        }
        row.addView(name)
        row.addView(tag)
        return row
    }

    private fun switchOrg(org: Organization) {
        if (!repo.isLoggedIn) {
            showMessage(getString(R.string.org_login_gate))
            return
        }
        binding.orgJoinButton.isEnabled = false
        lifecycleScope.launch {
            when (val r = repo.switchOrganization(org.id)) {
                is MobileRepository.Outcome.Ok -> {
                    if (isFinishing || isDestroyed) return@launch
                    showMessage(getString(R.string.org_switched, org.name))
                    load()
                }
                is MobileRepository.Outcome.Err -> showMessage(r.message)
            }
            if (isFinishing || isDestroyed) return@launch
            binding.orgJoinButton.isEnabled = true
        }
    }

    private fun join() {
        val code = binding.orgCodeInput.text.toString().trim()
        if (code.length != 8) {
            showMessage(getString(R.string.org_join_hint))
            return
        }
        binding.orgJoinButton.isEnabled = false
        lifecycleScope.launch {
            when (val r = repo.joinOrganization(code)) {
                is MobileRepository.Outcome.Ok -> {
                    binding.orgCodeInput.setText("")
                    renderResult(r.value)
                }
                is MobileRepository.Outcome.Err -> showMessage(r.message)
            }
            if (isFinishing || isDestroyed) return@launch
            binding.orgJoinButton.isEnabled = true
        }
    }

    /** 如实展示云端回传的组织与状态：先入池后审批时明确写「审核中」，不谎报已加入。 */
    private fun renderResult(orgs: List<Organization>) {
        binding.orgResultMessage.visibility = View.VISIBLE
        val names = orgs.map { it.name }.filter { it.isNotBlank() }.joinToString("、")
        if (names.isBlank()) {
            binding.orgResultMessage.text = getString(R.string.mine_join_ok)
            return
        }
        val applying = orgs.any { it.status == "applying" || it.status == "pending" }
        binding.orgResultMessage.text = if (applying) {
            getString(R.string.org_join_success_applying, names)
        } else {
            getString(R.string.org_join_success, names)
        }
    }

    private fun dp(value: Int): Int =
        TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, value.toFloat(), resources.displayMetrics).toInt()

    private fun color(resId: Int): Int =
        androidx.core.content.ContextCompat.getColor(this, resId)

    private fun showMessage(message: String) {
        Snackbar.make(binding.root, message, Snackbar.LENGTH_SHORT).show()
    }

    companion object {
        fun start(context: Context) {
            context.startActivity(Intent(context, OrgJoinActivity::class.java))
        }
    }
}
