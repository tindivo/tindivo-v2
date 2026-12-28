package com.tindivo.customer.feature.checkout

import com.tindivo.core.network.AppError
import java.util.UUID

/** En qué punto quedó el último envío de un intento. Ninguno de los dos prueba que el pedido NO exista. */
enum class AttemptPhase {
    /** Se marcó antes de enviar. Si el proceso muere aquí, al reabrir cuenta como incierto. */
    InFlight,

    /** Llegó una respuesta, o un error, que no confirma la creación. */
    Uncertain,
}

/**
 * El intento de pedido de una cuenta: su clave, la huella de la bolsa del último envío y cómo quedó.
 *
 * @param sentAtEpochMs cuándo salió el último envío; `null` solo en un registro que nunca se envió.
 * @param lastResponseDefinitive la última respuesta fue un 2xx o un 4xx: no hay que esperar para reenviar.
 * @param earlierFingerprints las huellas de los envíos ANTERIORES con esta clave que quedaron sin respuesta cierta:
 *   cualquiera de ellos pudo crear el pedido, y entonces no es el de la bolsa del último envío. También la del último,
 *   si su rechazo llegó tras un reenvío automático ([com.tindivo.core.network.ApiResult.Failure.afterResend]).
 */
data class Attempt(
    val key: String,
    val cartFingerprint: String,
    val phase: AttemptPhase,
    val sentAtEpochMs: Long?,
    val lastResponseDefinitive: Boolean,
    val earlierFingerprints: Set<String> = emptySet(),
)

/**
 * Todo lo que hay en disco: un intento por cuenta. Ninguna operación de una cuenta toca la entrada de otra y cerrar
 * sesión no borra nada.
 *
 * @param lost el archivo estaba corrupto, de una versión desconocida o con una clave ilegible: no se sabe qué pedidos
 *   quedaron inciertos. Mientras una cuenta no esté en [acknowledged], [OrderAttemptLedger.place] no envía nada.
 * @param acknowledged las cuentas cuya persona ya revisó «Mis pedidos» tras una pérdida.
 */
data class Ledger(
    val lost: Boolean = false,
    val acknowledged: Set<String> = emptySet(),
    val attempts: Map<String, Attempt> = emptyMap(),
)

/** Dónde vive el registro. En la app es DataStore (KT-9); en las pruebas, memoria. */
interface LedgerStore {
    suspend fun read(): Ledger

    suspend fun write(ledger: Ledger)
}

/** Si un pedido sigue en curso. */
enum class OrderLife {
    Open,

    /** Entregado o cancelado (un pedido que el negocio rechaza queda cancelado): ya no es el que la persona hace hoy. */
    Closed,

    /** No consta: el servidor no dijo el estado, o es uno que esta versión no conoce. Nunca se supone. */
    Unknown,
    ;

    companion object {
        private val CLOSED = setOf("delivered", "cancelled")

        /** Los de `ACTIVE_ORDER_STATUSES` de `packages/contracts/src/enums.ts`. */
        private val OPEN =
            setOf(
                "validando",
                "pending_acceptance",
                "awaiting_payment",
                "confirmed",
                "preparing",
                "waiting_driver",
                "heading_to_restaurant",
                "waiting_at_restaurant",
                "picked_up",
                "ready_for_pickup",
            )

        fun of(status: String?): OrderLife =
            when (status) {
                in CLOSED -> Closed
                in OPEN -> Open
                else -> Unknown
            }
    }
}

/** El pedido que el servidor ya tiene para una clave. */
data class AttemptOrder(
    val id: String,
    val shortId: String,
    val life: OrderLife,
)

/** Respuesta de `GET /customer/orders/attempts/{key}`. */
sealed interface LookupResult {
    /** Hay una fila vigente: el pedido con esa clave existe (se escribe en la misma transacción que el pedido). */
    data class Created(
        val order: AttemptOrder,
    ) : LookupResult

    /** No hay fila: ningún envío con esa clave creó el pedido (o ya venció la retención). */
    data object NotFound : LookupResult

    /** El servidor no sabe, la red falló o la consulta no se pudo leer. Lo seguro es no enviar nada. */
    data object Unknown : LookupResult
}

/**
 * Consulta si una clave ya creó su pedido. El servidor responde por la cuenta de la sesión, así que la respuesta solo
 * vale para [accountId] si la consulta salió con la sesión de esa cuenta: si no, la implementación devuelve
 * [LookupResult.Unknown].
 */
interface AttemptLookup {
    suspend fun lookup(
        key: UUID,
        accountId: String,
    ): LookupResult
}

/** En qué quedó un envío anterior que no tuvo respuesta, mirado sin enviar nada ([OrderAttemptLedger.openEarlier]). */
sealed interface EarlierOrder {
    /** Creó el pedido de esta bolsa, que sigue en curso: la bolsa ya se consumió. */
    data class Arrived(
        val order: AttemptOrder,
    ) : EarlierOrder

    /** No hay ningún envío en duda, o ya no importa: no creó nada, o su pedido terminó. */
    data object None : EarlierOrder

    /** Hay uno en duda y no se sabe en qué quedó, o su pedido no es el de esta bolsa: no se puede callar. */
    data object Unknown : EarlierOrder
}

/** Lo que pasó al intentar crear el pedido. */
sealed interface PlaceResult<out T> {
    /** 201 de la clave de este intento. */
    data class Created<T>(
        val data: T,
    ) : PlaceResult<T>

    /** Un intento anterior de esta misma bolsa ya había creado el pedido, que sigue en curso: no se creó otro. */
    data class AlreadyCreated(
        val order: AttemptOrder,
    ) : PlaceResult<Nothing>

    /** El servidor contestó con un error. La clave se conserva. */
    data class Failed(
        val error: AppError,
    ) : PlaceResult<Nothing>

    /** Otra llamada de la misma cuenta sigue en curso: no se leyó, no se envió y no se tocó el registro. */
    data object Busy : PlaceResult<Nothing>

    /** Un envío anterior pudo seguir en vuelo: se espera a que pase la ventana. No se envió nada. */
    data object StillProcessing : PlaceResult<Nothing>

    /**
     * No consta si el pedido existe, o cómo está. No se creó nada y se conserva todo: la UI enseña «Mis pedidos» y, si la
     * persona confirma, llama a [OrderAttemptLedger.acknowledgeReconciled].
     */
    data object NeedsReconciliation : PlaceResult<Nothing>

    /**
     * El pedido anterior existe y sigue en curso, pero no es (o no consta que sea) el de esta bolsa. Como
     * [NeedsReconciliation]: no se creó nada, se conserva todo y la persona decide; pero aquí sí se sabe que llegó.
     */
    data object EarlierOrderArrived : PlaceResult<Nothing>
}
