package com.ceobuddy.app.ui.hall

import android.view.LayoutInflater
import android.view.ViewGroup
import androidx.core.view.isVisible
import androidx.recyclerview.widget.RecyclerView
import coil.load
import com.ceobuddy.app.R
import com.ceobuddy.app.data.Capability
import com.ceobuddy.app.databinding.ItemCapabilityBinding
import com.google.android.material.chip.Chip

/**
 * 能力卡片列表。封面缺失时只留品牌色底（反黑盒：没有素材不摆假图）。
 */
class CapabilityAdapter(
    private val onClick: (Capability) -> Unit,
    private val onToggleFavorite: (Capability, Boolean) -> Unit,
) : RecyclerView.Adapter<CapabilityAdapter.VH>() {

    private val items = mutableListOf<Capability>()
    private var favorites: Set<String> = emptySet()

    fun submit(list: List<Capability>, favorites: Set<String>) {
        items.clear()
        items.addAll(list)
        this.favorites = favorites
        notifyDataSetChanged()
    }

    fun updateFavorites(value: Set<String>) {
        favorites = value
        notifyDataSetChanged()
    }

    inner class VH(val binding: ItemCapabilityBinding) : RecyclerView.ViewHolder(binding.root)

    override fun onCreateViewHolder(parent: ViewGroup, viewType: Int): VH {
        val binding = ItemCapabilityBinding.inflate(LayoutInflater.from(parent.context), parent, false)
        return VH(binding)
    }

    override fun getItemCount(): Int = items.size

    override fun onBindViewHolder(holder: VH, position: Int) {
        val item = items[position]
        val b = holder.binding
        b.name.text = item.name
        b.description.text = item.description
        val context = b.root.context
        b.statusBadge.text = context.getString(
            if (item.enabled) R.string.capability_enabled_badge else R.string.capability_disabled_badge,
        )
        b.statusBadge.setBackgroundResource(
            if (item.enabled) R.drawable.bg_badge_enabled else R.drawable.bg_badge_disabled,
        )

        val cover = item.mediaJson?.cover
        b.cover.setBackgroundColor(context.getColor(R.color.hero_bottom))
        if (!cover.isNullOrBlank()) {
            b.cover.load(cover) {
                crossfade(true)
                error(R.drawable.bg_image_scrim)
            }
        } else {
            b.cover.setImageDrawable(null)
        }

        b.highlights.removeAllViews()
        item.mediaJson?.highlights?.take(4)?.forEach { text ->
            val chip = Chip(context).apply {
                this.text = text
                isCheckable = false
                isClickable = false
                setChipBackgroundColorResource(R.color.chip_bg)
                setTextColor(context.getColor(R.color.text_secondary))
                textSize = 11f
            }
            b.highlights.addView(chip)
        }

        val boundary = item.mediaJson?.boundary
        b.boundary.isVisible = !boundary.isNullOrBlank()
        b.boundary.text = boundary?.let { context.getString(R.string.boundary_label) + "：" + it }.orEmpty()

        b.favorite.setImageResource(
            if (favorites.contains(item.id)) R.drawable.ic_star else R.drawable.ic_star_border,
        )
        b.favorite.setOnClickListener {
            val added = !favorites.contains(item.id)
            favorites = if (added) favorites + item.id else favorites - item.id
            onToggleFavorite(item, added)
            b.favorite.setImageResource(if (added) R.drawable.ic_star else R.drawable.ic_star_border)
        }

        b.root.setOnClickListener { onClick(item) }
    }
}
