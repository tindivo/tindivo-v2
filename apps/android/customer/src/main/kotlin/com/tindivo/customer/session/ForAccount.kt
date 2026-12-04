package com.tindivo.customer.session

import kotlinx.coroutines.ExperimentalForInheritanceCoroutinesApi
import kotlinx.coroutines.flow.FlowCollector
import kotlinx.coroutines.flow.StateFlow

/**
 * Un dato de cuenta con el sello de para quién se calculó: [viewer] es la cuenta con sesión abierta cuando se calculó
 * (`null`, un invitado). El valor es privado y la única salida es [openFor]: se abre en el momento de entregarlo, con la
 * cuenta vigente de ese momento, y solo sale si es la del sello. Así una caché que guardó el dato de A no puede
 * entregárselo a B: lo que se guarda lleva el sello, lo que se entrega se abre.
 *
 * No hay otra forma de leerlo (ni `value` público, ni `toString` con el contenido): quien necesite el dato tiene que
 * decir para quién.
 */
class ForAccount<out T : Any> private constructor(
    private val viewer: String?,
    private val value: T,
) {
    /** El dato si [account] es la cuenta para la que se calculó; `null` si no. */
    fun openFor(account: String?): T? = if (viewer == account) value else null

    /** Transforma el dato conservando el sello. */
    fun <R : Any> map(transform: (T) -> R): ForAccount<R> = ForAccount(viewer, transform(value))

    override fun toString(): String = "ForAccount(viewer=$viewer)"

    companion object {
        /** Sella [value] como calculado para [viewer] (`null`, un invitado). */
        fun <T : Any> seal(
            viewer: String?,
            value: T,
        ): ForAccount<T> = ForAccount(viewer, value)
    }
}

/**
 * La vista pública de un estado sellado: cada lectura (`value`) y cada entrega a un colector abren el sello en ese
 * momento con [account]. Sin sello, o con el de otra cuenta, sale [ifNot]. Lo que se guarda en caché (la fuente) lleva
 * sello; lo que se publica nunca es el valor guardado.
 */
internal fun <T : Any, R> StateFlow<ForAccount<T>?>.openedFor(
    account: () -> String?,
    ifNot: R,
    transform: (T) -> R,
): StateFlow<R> = OpenedStateFlow(this, account, ifNot, transform)

@OptIn(ExperimentalForInheritanceCoroutinesApi::class)
private class OpenedStateFlow<T : Any, R>(
    private val source: StateFlow<ForAccount<T>?>,
    private val account: () -> String?,
    private val ifNot: R,
    private val transform: (T) -> R,
) : StateFlow<R> {
    private fun open(sealed: ForAccount<T>?): R = sealed?.openFor(account())?.let(transform) ?: ifNot

    override val value: R get() = open(source.value)

    override val replayCache: List<R> get() = listOf(value)

    override suspend fun collect(collector: FlowCollector<R>): Nothing = source.collect { collector.emit(open(it)) }
}
