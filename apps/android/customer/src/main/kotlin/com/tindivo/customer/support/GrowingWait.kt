package com.tindivo.customer.support

/**
 * Esperas crecientes entre dos intentos contra el disco: [first], y cada una [factor] veces la anterior, hasta [max]. No
 * se agotan: un disco lleno puede tardar horas en liberarse, y con el tope el celular casi no trabaja mientras tanto.
 */
internal class GrowingWait(
    private val first: Long,
    private val max: Long,
    private val factor: Int,
) {
    private var next = first

    fun next(): Long = next.also { next = (it * factor).coerceAtMost(max) }

    fun reset() {
        next = first
    }
}
