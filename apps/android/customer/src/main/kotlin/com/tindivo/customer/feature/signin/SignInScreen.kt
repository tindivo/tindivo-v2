package com.tindivo.customer.feature.signin

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Checkbox
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.res.imageResource
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLinkStyles
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.withLink
import androidx.compose.ui.tooling.preview.Preview
import androidx.compose.ui.unit.dp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.tindivo.core.designsystem.TindivoBorder
import com.tindivo.core.designsystem.TindivoColors
import com.tindivo.core.designsystem.TindivoSpacing
import com.tindivo.core.designsystem.TindivoTheme
import com.tindivo.customer.BuildConfig
import com.tindivo.customer.R

/** Une el ViewModel con la pantalla y con el selector de Google; es lo único de este archivo que conoce Hilt. */
@Composable
fun SignInDestination(
    onBack: () -> Unit,
    onNeedsProfile: () -> Unit,
    viewModel: SignInViewModel = hiltViewModel(),
) {
    val state = viewModel.state.collectAsStateWithLifecycle().value
    val termsChecked by viewModel.termsChecked.collectAsStateWithLifecycle()
    val uriHandler = LocalUriHandler.current
    val closePending = viewModel.closePending.collectAsStateWithLifecycle().value
    val context = LocalContext.current
    val google = remember(context) { CredentialManagerGoogleSource(context, BuildConfig.GOOGLE_WEB_CLIENT_ID) }
    LaunchedEffect(state) {
        when (state) {
            SignInUiState.Done -> onBack()
            SignInUiState.NeedsProfile -> onNeedsProfile()
            else -> Unit
        }
    }
    SignInScreen(
        state = state,
        googleAvailable = BuildConfig.GOOGLE_WEB_CLIENT_ID.isNotBlank(),
        onGoogle = { viewModel.signIn(google) },
        onBack = onBack,
        termsChecked = termsChecked,
        onTermsChecked = viewModel::onTermsChecked,
        onOpenLink = { path -> uriHandler.openUri(BuildConfig.WEB_BASE_URL + path) },
        closePending = closePending,
        onRetryClose = viewModel::retryClose,
    )
}

@Composable
fun SignInScreen(
    state: SignInUiState,
    googleAvailable: Boolean,
    onGoogle: () -> Unit,
    onBack: () -> Unit,
    termsChecked: Boolean = false,
    onTermsChecked: (Boolean) -> Unit = {},
    onOpenLink: (String) -> Unit = {},
    closePending: Boolean = false,
    onRetryClose: () -> Unit = {},
) {
    val checkboxFocus = remember { FocusRequester() }
    // Mientras entra y registra la aceptación, «atrás» no hace nada: no se abandona a medias.
    val busy = state is SignInUiState.Loading || state is SignInUiState.NeedsProfile
    BackHandler(enabled = busy) {}
    // Cada toque sin la casilla deja el foco en ella (TalkBack lee el aviso); `taps` cambia aunque el estado «se repita».
    LaunchedEffect((state as? SignInUiState.TermsMissing)?.taps) {
        if (state is SignInUiState.TermsMissing) checkboxFocus.requestFocus()
    }
    Scaffold { innerPadding ->
        Column(
            modifier =
                Modifier
                    .fillMaxSize()
                    .padding(innerPadding)
                    .verticalScroll(rememberScrollState())
                    .padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(16.dp),
        ) {
            SignInArt()
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(text = stringResource(R.string.signin_title), style = MaterialTheme.typography.headlineMedium)
                if (googleAvailable) {
                    Text(
                        text = stringResource(R.string.signin_subtitle),
                        style = MaterialTheme.typography.bodyLarge,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }
            if (closePending) {
                Text(
                    text = stringResource(R.string.signin_close_pending),
                    color = MaterialTheme.colorScheme.error,
                    modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite },
                )
                TextButton(onClick = onRetryClose, modifier = Modifier.heightIn(min = 48.dp)) {
                    Text(text = stringResource(R.string.signin_close_retry))
                }
            }
            if (googleAvailable) {
                TermsCheckbox(
                    checked = termsChecked,
                    onChecked = onTermsChecked,
                    onOpenLink = onOpenLink,
                    focusRequester = checkboxFocus,
                )
                // Mientras se abre «Completa tu perfil» el botón sigue ocupado: un toque más no vuelve a entrar.
                GoogleButton(
                    loading = state is SignInUiState.Loading || state is SignInUiState.NeedsProfile,
                    looksOff = !termsChecked,
                    onClick = onGoogle,
                )
                if (state is SignInUiState.TermsMissing) {
                    Text(
                        text = stringResource(R.string.signin_terms_missing),
                        color = MaterialTheme.colorScheme.error,
                        modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite },
                    )
                }
                if (state is SignInUiState.TermsNotSaved) {
                    Text(
                        text = stringResource(R.string.signin_terms_not_saved),
                        color = MaterialTheme.colorScheme.error,
                        modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite },
                    )
                }
                if (state is SignInUiState.Failed) {
                    Text(
                        text = stringResource(R.string.signin_error),
                        color = MaterialTheme.colorScheme.error,
                        modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite },
                    )
                }
            } else {
                Text(text = stringResource(R.string.signin_unavailable), style = MaterialTheme.typography.bodyLarge)
            }
            TextButton(onClick = onBack, enabled = !busy, modifier = Modifier.heightIn(min = 48.dp)) {
                Text(text = stringResource(R.string.signin_not_now))
            }
        }
    }
}

/** La ilustración del tablero «Entrar», sobre crema. Decorativa: el título dice qué es la pantalla. */
@Composable
private fun SignInArt() {
    // imageResource y no painterResource: solo decodifica el webp, sin el lector de vectores XML.
    Image(
        bitmap = ImageBitmap.imageResource(R.drawable.img_signin),
        contentDescription = null,
        contentScale = ContentScale.Fit,
        modifier =
            Modifier
                .fillMaxWidth()
                .height(ART_HEIGHT)
                .clip(RoundedCornerShape(28.dp))
                .background(ArtCream),
    )
}

private val ART_HEIGHT = 240.dp

/** El crema del fondo de la ilustración (#FEF6ED del tablero), para que no se le note el borde. */
private val ArtCream = Color(color = 0xFFFEF6ED)

/**
 * La casilla va siempre, desmarcada. Toda la fila se toca (48 dp) y «Términos» y «Política de privacidad» son enlaces
 * dentro de la misma frase: abren la web en el navegador (CUS-AUT-020).
 */
@Composable
private fun TermsCheckbox(
    checked: Boolean,
    onChecked: (Boolean) -> Unit,
    onOpenLink: (String) -> Unit,
    focusRequester: FocusRequester,
) {
    val linkStyles =
        TextLinkStyles(
            style = SpanStyle(color = TindivoColors.brandText, textDecoration = TextDecoration.Underline),
        )
    val intro = stringResource(R.string.signin_terms_intro)
    val joiner = stringResource(R.string.signin_terms_joiner)
    val terms = stringResource(R.string.signin_terms_link)
    val privacy = stringResource(R.string.signin_privacy_link)
    val label =
        remember(intro, joiner, terms, privacy, onOpenLink) {
            buildAnnotatedString {
                append(intro)
                withLink(LinkAnnotation.Clickable("terms", linkStyles) { onOpenLink(TERMS_PATH) }) { append(terms) }
                append(joiner)
                withLink(
                    LinkAnnotation.Clickable("privacy", linkStyles) { onOpenLink(PRIVACY_PATH) },
                ) { append(privacy) }
            }
        }
    Row(
        modifier =
            Modifier
                .fillMaxWidth()
                .heightIn(min = 48.dp)
                .focusRequester(focusRequester)
                .toggleable(value = checked, role = Role.Checkbox, onValueChange = onChecked),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        // El control solo dibuja: el toque lo recibe toda la fila.
        Checkbox(checked = checked, onCheckedChange = null, modifier = Modifier.padding(horizontal = 12.dp))
        Text(text = label, style = MaterialTheme.typography.bodyMedium, modifier = Modifier.padding(end = 8.dp))
    }
}

private const val TERMS_PATH = "/terminos"
private const val PRIVACY_PATH = "/privacidad"

@Composable
private fun GoogleButton(
    loading: Boolean,
    looksOff: Boolean,
    onClick: () -> Unit,
) {
    // Con la casilla vacía el botón se ve igual de activo: al tocarlo se explica qué falta (CA-AUT-P1). Solo el lector
    // de pantalla recibe el aviso de estado.
    val offHint = stringResource(R.string.signin_terms_talkback)
    // Blanco con contorno: las pautas de Google piden su «G» sobre fondo claro, no sobre el naranja del botón principal.
    OutlinedButton(
        onClick = onClick,
        enabled = !loading,
        modifier =
            Modifier.fillMaxWidth().height(TindivoSpacing.primaryButtonHeight).semantics {
                if (looksOff) stateDescription = offHint
            },
        colors =
            ButtonDefaults.outlinedButtonColors(
                containerColor = MaterialTheme.colorScheme.surfaceContainerLowest,
                contentColor = MaterialTheme.colorScheme.onSurface,
            ),
        border = BorderStroke(TindivoBorder.width, MaterialTheme.colorScheme.outline),
        contentPadding = PaddingValues(horizontal = 24.dp, vertical = 12.dp),
    ) {
        if (loading) {
            CircularProgressIndicator(modifier = Modifier.padding(end = 12.dp).size(20.dp), strokeWidth = 2.dp)
        } else {
            Image(
                painter = painterResource(R.drawable.ic_google_g),
                contentDescription = null,
                modifier = Modifier.padding(end = 12.dp).size(24.dp),
            )
        }
        Text(text = stringResource(R.string.signin_google), style = MaterialTheme.typography.titleMedium)
    }
}

@Preview(showBackground = true)
@Composable
private fun SignInPreview() {
    TindivoTheme {
        SignInScreen(state = SignInUiState.Failed, googleAvailable = true, onGoogle = {}, onBack = {})
    }
}
