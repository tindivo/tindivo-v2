package com.tindivo.customer.session

import kotlinx.coroutines.ExperimentalForInheritanceCoroutinesApi
import kotlinx.coroutines.flow.FlowCollector
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.distinctUntilChanged

/**
 * Un dato de cuenta con el sello de para quién se calculó: [viewer] es la cuenta con sesión abierta cuando se calculó
 * (`null`, un invitado). El valor es privado y la única salida es [openFor]: se abre en el momento de entregarlo, con la
 * cuenta vigente de ese momento, y solo sale si es la del sello. Así una caché que guardó el dato de A no puede
 * entregárselo a B: lo que se guarda lleva el sello, lo que se entrega se abre.
 *
 * No hay otra forma de leerlo (ni `value` público, ni `toString` con el contenido): quien necesite el dato tiene que
 * decir para quién.
 */
class ForAccount<out T> private constructor(
    private val viewer: String?,
    private val value: T,
) {
    /** El dato si [account] es la cuenta para la que se calculó; `null` si no. */
    fun openFor(account: String?): T? = if (viewer == account) value else null

    /** Transforma el dato conservando el sello. */
    fun <R> map(transform: (T) -> R): ForAccount<R> = ForAccount(viewer, transform(value))

    /**
     * Como [map], y además le dice a [transform] para qué cuenta es el dato: así lo que se toque en pantalla puede llevar
     * esa cuenta, no la que esté vigente al escribir. El resultado sigue sellado: solo le llega a ella.
     */
    fun <R> mapWithViewer(transform: (viewer: String?, value: T) -> R): ForAccount<R> =
        ForAccount(viewer, transform(viewer, value))

    override fun toString(): String = "ForAccount(viewer=$viewer)"

    companion object {
        /** Sella [value] como calculado para [viewer] (`null`, un invitado). */
        fun <T> seal(
            viewer: String?,
            value: T,
        ): ForAccount<T> = ForAccount(viewer, value)
    }
}

/**
 * La vista pública de un estado sellado: cada lectura (`value`) y cada entrega a un colector abren el sello en ese
 * momento con la cuenta de [session]. Sin sello, o con el de otra cuenta, sale [ifNot]. Lo que se guarda (la fuente)
 * lleva sello; lo que se publica nunca es el valor guardado.
 *
 * El colector combina la fuente con la sesión: cuando la cuenta cambia, vuelve a abrir el sello y entrega al instante,
 * aunque la fuente no emita (no hace falta que dependa de la sesión).
 *
 * Se lee y se colecta en el hilo principal, donde se publica [session] (ver [SessionStore.state]): abrir y entregar van
 * sin suspensión en medio, así que la publicación de otra cuenta no cabe entre ambos (CAX-003 de N6).
 */
internal fun <T, R> StateFlow<ForAccount<T>?>.openedFor(
    session: StateFlow<SessionState>,
    ifNot: R,
    transform: (T) -> R,
): StateFlow<R> = OpenedStateFlow(this, session, ifNot, transform)

@OptIn(ExperimentalForInheritanceCoroutinesApi::class)
private class OpenedStateFlow<T, R>(
    private val source: StateFlow<ForAccount<T>?>,
    private val session: StateFlow<SessionState>,
    private val ifNot: R,
    private val transform: (T) -> R,
) : StateFlow<R> {
    private fun open(sealed: ForAccount<T>?): R =
        sealed?.openFor(session.value.signedInAccount())?.let(transform) ?: ifNot

    override val value: R get() = open(source.value)

    override val replayCache: List<R> get() = listOf(value)

    override suspend fun collect(collector: FlowCollector<R>): Nothing {
        combine(source, session) { sealed, _ -> open(sealed) }.distinctUntilChanged().collect(collector)
        error("Un StateFlow no termina")
    }
}
