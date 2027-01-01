package com.ceobuddy.app.ui.hall

import android.os.Bundle
import android.text.Editable
import android.text.TextWatcher
import android.view.LayoutInflater
import android.view.View
import android.view.ViewGroup
import androidx.core.view.isVisible
import androidx.fragment.app.Fragment
import androidx.lifecycle.lifecycleScope
import androidx.recyclerview.widget.LinearLayoutManager
import com.ceobuddy.app.App
import com.ceobuddy.app.R
import com.ceobuddy.app.data.BootstrapPayload
import com.ceobuddy.app.data.MobileRepository
import com.ceobuddy.app.databinding.FragmentHallBinding
import com.ceobuddy.app.ui.detail.DetailActivity
import com.google.android.material.chip.Chip
import com.google.android.material.snackbar.Snackbar
import kotlinx.coroutines.launch

/**
 * 能力大厅：首屏启动数据（组织 / 能力目录 / 钱包），搜索 + 分类筛选 + 收藏。
 * 网络异常时展示内置演示目录并明确标注，不阻塞浏览。
 */
class HallFragment : Fragment() {

    private var _binding: FragmentHallBinding? = null
    private val binding get() = requireNotNull(_binding)

    private val repo by lazy { App.get().repository }
    private lateinit var adapter: CapabilityAdapter

    private var payload: BootstrapPayload? = null
    private var query: String = ""
    private var filterTag: String = FILTER_ALL

    override fun onCreateView(
        inflater: LayoutInflater,
        container: ViewGroup?,
        savedInstanceState: Bundle?,
    ): View {
        _binding = FragmentHallBinding.inflate(inflater, container, false)
        return binding.root
    }

    override fun onViewCreated(view: View, savedInstanceState: Bundle?) {
        adapter = CapabilityAdapter(
            onClick = { DetailActivity.start(requireContext(), it.id) },
            onToggleFavorite = { item, _ ->
                repo.toggleFavorite(item.id)
                adapter.updateFavorites(repo.favorites().toSet())
            },
        )
        binding.capabilityList.layoutManager = LinearLayoutManager(requireContext())
        binding.capabilityList.adapter = adapter

        binding.searchInput.addTextChangedListener(object : TextWatcher {
            override fun beforeTextChanged(s: CharSequence?, a: Int, b: Int, c: Int) = Unit
            override fun onTextChanged(s: CharSequence?, a: Int, b: Int, c: Int) = Unit
            override fun afterTextChanged(s: Editable?) {
                query = s?.toString().orEmpty().trim()
                renderList()
            }
        })

        binding.filterChips.setOnCheckedStateChangeListener { _, checkedIds ->
            val id = checkedIds.firstOrNull() ?: return@setOnCheckedStateChangeListener
            val chip = binding.filterChips.findViewById<Chip>(id) ?: return@setOnCheckedStateChangeListener
            filterTag = chip.tag as? String ?: FILTER_ALL
            renderList()
        }

        load()
    }

    override fun onResume() {
        super.onResume()
        // 详情页可能刚开过通；回到大厅刷新一次状态与收藏。
        if (payload != null) load()
    }

    private fun load() {
        viewLifecycleOwner.lifecycleScope.launch {
            // 设备注册与启动数据互不依赖（游客态 bootstrap 无需设备头），并发跑缩短首屏等待；
            // 注册失败不阻断大厅浏览，但必须可见（便于排查网络问题）。
            val deviceJob = launch {
                if (repo.ensureDevice() is MobileRepository.Outcome.Err && _binding != null) {
                    Snackbar.make(binding.root, R.string.hall_device_register_failed, Snackbar.LENGTH_LONG).show()
                }
            }
            val result = runCatching { repo.bootstrap() }.getOrElse { error ->
                val root = _binding?.root ?: run { deviceJob.cancel(); return@launch }
                Snackbar.make(root, error.message ?: "加载失败", Snackbar.LENGTH_SHORT).show()
                return@launch
            }
            // 加载期间用户可能切 tab / 离开页面导致 view 销毁，所有 UI 访问必须先查 _binding。
            val b = _binding ?: run { deviceJob.cancel(); return@launch }
            payload = result.payload
            b.offlineBanner.isVisible = result.offline
            buildFilterChips(result.payload)
            bindStats(result.payload)
            renderList()
            deviceJob.join()
        }
    }

    private fun bindStats(data: BootstrapPayload) {
        binding.statOrgsValue.text = data.organizations.size.toString()
        binding.statEnabledValue.text = data.capabilities.count { it.enabled }.toString()
        binding.statBalanceValue.text = data.wallet.remainingMsgs.toString()
    }

    private fun buildFilterChips(data: BootstrapPayload) {
        val group = binding.filterChips
        group.removeAllViews()
        val tags = listOf(FILTER_ALL, FILTER_ENABLED) + data.capabilities.map { it.category }.distinct()
        tags.forEachIndexed { index, tag ->
            val chip = Chip(requireContext()).apply {
                text = tag
                this.tag = tag
                isCheckable = true
                isChecked = index == 0
                setChipBackgroundColorResource(R.color.chip_bg)
                setTextColor(requireContext().getColor(R.color.text_secondary))
            }
            group.addView(chip)
        }
        filterTag = FILTER_ALL
    }

    private fun renderList() {
        val data = payload ?: return
        val list = data.capabilities.filter { item ->
            val matchesQuery = query.isBlank() ||
                item.name.contains(query, ignoreCase = true) ||
                item.category.contains(query, ignoreCase = true) ||
                item.description.contains(query, ignoreCase = true)
            val matchesFilter = when (filterTag) {
                FILTER_ENABLED -> item.enabled
                FILTER_ALL -> true
                else -> item.category == filterTag
            }
            matchesQuery && matchesFilter
        }
        adapter.submit(list, repo.favorites().toSet())
        binding.emptyView.isVisible = list.isEmpty()
    }

    override fun onDestroyView() {
        super.onDestroyView()
        _binding = null
    }

    companion object {
        private const val FILTER_ALL = "全部"
        private const val FILTER_ENABLED = "已开通"
    }
}
