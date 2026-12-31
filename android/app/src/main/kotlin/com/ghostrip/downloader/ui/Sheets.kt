package com.ghostrip.downloader.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsFocusedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Check
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.input.nestedscroll.NestedScrollConnection
import androidx.compose.ui.input.nestedscroll.NestedScrollSource
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.Velocity
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.ghostrip.downloader.ui.theme.AccentOnOrange
import com.ghostrip.downloader.ui.theme.AccentOrange
import com.ghostrip.downloader.ui.theme.AccentOrangeSoft
import com.ghostrip.downloader.ui.theme.BorderHighlight
import com.ghostrip.downloader.ui.theme.BorderSubtle
import com.ghostrip.downloader.ui.theme.DangerRed
import com.ghostrip.downloader.ui.theme.DialogDark
import com.ghostrip.downloader.ui.theme.FgBright
import com.ghostrip.downloader.ui.theme.FgMuted
import com.ghostrip.downloader.ui.theme.FgNormal
import com.ghostrip.downloader.ui.theme.Inter
import com.ghostrip.downloader.ui.theme.RecessedDark

/** Every sheet of the app. [scrolls] is false when the content has a list that scrolls by itself. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun AppSheet(onClose: () -> Unit, scrolls: Boolean = true, content: @Composable ColumnScope.() -> Unit) {
    ModalBottomSheet(
        onDismissRequest = onClose,
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        shape = RoundedCornerShape(topStart = 24.dp, topEnd = 24.dp),
        containerColor = DialogDark,
        dragHandle = { SheetHandle() },
    ) {
        Column(
            modifier = Modifier
                .imePadding()
                .then(if (scrolls) Modifier.nestedScroll(KeepSheetOpen).verticalScroll(rememberScrollState()) else Modifier)
                .padding(bottom = 12.dp),
            content = content,
        )
    }
}

@Composable
internal fun SheetHandle() {
    Box(
        Modifier
            .padding(vertical = 10.dp)
            .size(width = 36.dp, height = 4.dp)
            .clip(RoundedCornerShape(2.dp))
            .background(BorderHighlight),
    )
}

/** Scrolling up stops at the first row. The sheet itself is pulled down by its header. */
internal object KeepSheetOpen : NestedScrollConnection {
    override fun onPostScroll(consumed: Offset, available: Offset, source: NestedScrollSource): Offset =
        Offset(0f, available.y.coerceAtLeast(0f))

    override suspend fun onPostFling(consumed: Velocity, available: Velocity): Velocity = available
}

@Composable
internal fun SheetHeader(title: String, subtitle: String? = null, leading: (@Composable () -> Unit)? = null, trailing: (@Composable () -> Unit)? = null) {
    Row(
        Modifier.fillMaxWidth().padding(start = 20.dp, end = 16.dp, top = 2.dp, bottom = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (leading != null) {
            leading()
            Spacer(Modifier.width(12.dp))
        }
        Column(Modifier.weight(1f)) {
            Text(
                text = title,
                color = FgBright,
                fontSize = 18.sp,
                fontWeight = FontWeight.SemiBold,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.semantics { heading() },
            )
            if (subtitle != null) Text(subtitle, color = FgMuted, fontSize = 14.sp, maxLines = 2, overflow = TextOverflow.Ellipsis)
        }
        trailing?.invoke()
    }
}

/** One thing to do. */
@Composable
internal fun SheetRow(text: String, icon: ImageVector?, onClick: () -> Unit, isDanger: Boolean = false, subtitle: String? = null, trailing: (@Composable () -> Unit)? = null) {
    val color = if (isDanger) DangerRed else FgBright
    SheetRowFrame(Modifier.clickable(role = Role.Button, onClick = onClick)) {
        if (icon != null) {
            Icon(icon, contentDescription = null, tint = if (isDanger) DangerRed else FgMuted, modifier = Modifier.size(22.dp))
            Spacer(Modifier.width(16.dp))
        }
        RowTexts(text, subtitle, color)
        trailing?.invoke()
    }
}

/** One of a few choices; the chosen one has a tick. */
@Composable
internal fun OptionRow(text: String, isChosen: Boolean, onClick: () -> Unit, subtitle: String? = null) {
    SheetRowFrame(Modifier.selectable(isChosen, role = Role.RadioButton, onClick = onClick)) {
        RowTexts(text, subtitle, if (isChosen) AccentOrange else FgBright)
        if (isChosen) Icon(Icons.Rounded.Check, contentDescription = null, tint = AccentOrange, modifier = Modifier.size(22.dp))
    }
}

@Composable
private fun RowScope.RowTexts(text: String, subtitle: String?, color: Color) {
    Column(Modifier.weight(1f)) {
        Text(text, color = color, fontSize = 16.sp, maxLines = 2, overflow = TextOverflow.Ellipsis)
        if (subtitle != null) Text(subtitle, color = FgMuted, fontSize = 13.sp, maxLines = 2, overflow = TextOverflow.Ellipsis)
    }
}

@Composable
private fun SheetRowFrame(modifier: Modifier, content: @Composable RowScope.() -> Unit) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .then(modifier)
            .heightIn(min = 52.dp)
            .padding(horizontal = 20.dp, vertical = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
        content = content,
    )
}

@Composable
internal fun SheetLine() {
    Box(Modifier.padding(horizontal = 20.dp, vertical = 6.dp).fillMaxWidth().height(1.dp).background(BorderSubtle))
}

/** Orange text that can be tapped. */
@Composable
internal fun TextAction(text: String, onClick: () -> Unit, modifier: Modifier = Modifier, icon: ImageVector? = null, color: Color = AccentOrange) {
    TextButton(onClick = onClick, modifier = modifier.heightIn(min = 44.dp), contentPadding = PaddingValues(horizontal = 10.dp)) {
        if (icon != null) {
            Icon(icon, contentDescription = null, tint = color, modifier = Modifier.size(18.dp))
            Spacer(Modifier.width(4.dp))
        }
        Text(text, color = color, fontSize = 14.sp, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
    }
}

internal enum class ButtonLook { PRIMARY, QUIET, DANGER }

/** Round at the ends. A screen has one [ButtonLook.PRIMARY] at most. */
@Composable
internal fun AppButton(
    text: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    look: ButtonLook = ButtonLook.PRIMARY,
    icon: ImageVector? = null,
    enabled: Boolean = true,
    height: Dp = 46.dp,
    padding: Dp = 16.dp,
) {
    Button(
        onClick = onClick,
        enabled = enabled,
        shape = CircleShape,
        contentPadding = PaddingValues(horizontal = padding),
        colors = ButtonDefaults.buttonColors(
            containerColor = if (look == ButtonLook.PRIMARY) AccentOrange else Color(0x14FFFFFF),
            contentColor = when (look) {
                ButtonLook.PRIMARY -> AccentOnOrange
                ButtonLook.QUIET -> FgBright
                ButtonLook.DANGER -> DangerRed
            },
            disabledContainerColor = RecessedDark,
            disabledContentColor = FgMuted,
        ),
        modifier = modifier.heightIn(min = height),
    ) {
        if (icon != null) {
            Icon(icon, contentDescription = null, modifier = Modifier.size(20.dp))
            Spacer(Modifier.width(8.dp))
        }
        Text(text, fontSize = 15.sp, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
    }
}

/** An icon with a touch target of 44 dp. */
@Composable
internal fun IconAction(icon: ImageVector, description: String, onClick: () -> Unit, modifier: Modifier = Modifier, tint: Color = FgMuted, iconSize: Dp = 22.dp) {
    IconButton(onClick = onClick, modifier = modifier.size(44.dp)) {
        Icon(icon, contentDescription = description, tint = tint, modifier = Modifier.size(iconSize))
    }
}

/** A round chip that is on or off. */
@Composable
internal fun ChoiceChip(text: String, isChosen: Boolean, onClick: () -> Unit, modifier: Modifier = Modifier) {
    Box(
        modifier
            .clip(CircleShape)
            .background(if (isChosen) AccentOrangeSoft else Color(0x12FFFFFF))
            .selectable(isChosen, role = Role.Tab, onClick = onClick)
            .heightIn(min = 44.dp)
            .padding(horizontal = 16.dp),
        contentAlignment = Alignment.Center,
    ) {
        Text(text, color = if (isChosen) AccentOrange else FgNormal, fontSize = 14.sp, fontWeight = FontWeight.SemiBold, maxLines = 1)
    }
}

/** The one text field of the app. [actions] stand at its end. */
@Composable
internal fun AppTextField(
    value: String,
    onValueChange: (String) -> Unit,
    hint: String,
    modifier: Modifier = Modifier,
    icon: ImageVector? = null,
    height: Dp = 48.dp,
    keyboardOptions: KeyboardOptions = KeyboardOptions.Default,
    keyboardActions: KeyboardActions = KeyboardActions.Default,
    actions: @Composable RowScope.() -> Unit = {},
) {
    val interactionSource = remember { MutableInteractionSource() }
    val isFocused by interactionSource.collectIsFocusedAsState()
    Row(
        modifier = modifier
            .fillMaxWidth()
            .heightIn(min = height)
            .clip(CircleShape)
            .background(RecessedDark)
            .border(if (isFocused) 1.5.dp else 1.dp, if (isFocused) AccentOrange else BorderSubtle, CircleShape)
            .padding(start = 16.dp, end = 2.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (icon != null) {
            Icon(icon, contentDescription = null, tint = FgMuted, modifier = Modifier.size(20.dp))
            Spacer(Modifier.width(10.dp))
        }
        BasicTextField(
            value = value,
            onValueChange = onValueChange,
            singleLine = true,
            textStyle = TextStyle(color = FgBright, fontSize = 16.sp, fontFamily = Inter),
            cursorBrush = SolidColor(AccentOrange),
            keyboardOptions = keyboardOptions,
            keyboardActions = keyboardActions,
            interactionSource = interactionSource,
            decorationBox = { field ->
                Box(contentAlignment = Alignment.CenterStart) {
                    if (value.isEmpty()) Text(hint, color = FgMuted, fontSize = 16.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    field()
                }
            },
            modifier = Modifier.weight(1f).padding(vertical = 10.dp),
        )
        actions()
    }
}

/** Only the picture of a switch: the whole row takes the tap. */
@Composable
internal fun AppSwitch(isOn: Boolean) {
    Switch(
        checked = isOn,
        onCheckedChange = null,
        colors = SwitchDefaults.colors(
            checkedThumbColor = AccentOnOrange,
            checkedTrackColor = AccentOrange,
            uncheckedThumbColor = FgMuted,
            uncheckedTrackColor = RecessedDark,
            uncheckedBorderColor = BorderHighlight,
        ),
    )
}

/** Says why there is nothing here, and what to do about it. */
@Composable
internal fun EmptyNote(title: String, text: String? = null, modifier: Modifier = Modifier, action: (@Composable () -> Unit)? = null) {
    Column(
        modifier.fillMaxWidth().padding(horizontal = 32.dp, vertical = 40.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        Text(title, color = FgBright, fontSize = 16.sp, fontWeight = FontWeight.SemiBold, textAlign = TextAlign.Center)
        if (text != null) Text(text, color = FgMuted, fontSize = 14.sp, textAlign = TextAlign.Center)
        if (action != null) {
            Spacer(Modifier.height(14.dp))
            action()
        }
    }
}
