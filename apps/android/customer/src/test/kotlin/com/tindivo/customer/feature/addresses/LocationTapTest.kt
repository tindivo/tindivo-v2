package com.tindivo.customer.feature.addresses

import com.tindivo.customer.support.LocationPermission
import com.tindivo.customer.support.LocationTap
import com.tindivo.customer.support.locationTap
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * «Ubicación sin insistir»: qué hace un toque en «Usar mi ubicación» según el permiso y lo que la persona ya contestó
 * en esta pantalla. Los cinco estados: sin pedir, concedido, negado una vez, negado para siempre y «solo esta vez».
 */
class LocationTapTest {
    @Test
    fun `sin pedir nunca, el toque pide el permiso y antes se explica para que`() {
        assertEquals(LocationTap.AskNow, locationTap(granted = false, answer = null))
        assertTrue(locationReasonVisible(granted = false, answer = null))
    }

    @Test
    fun `concedido, el toque lee sin preguntar y no hay explicacion`() {
        assertEquals(LocationTap.ReadNow, locationTap(granted = true, answer = null))
        assertEquals(LocationTap.ReadNow, locationTap(granted = true, answer = LocationPermission.Granted))
        assertFalse(locationReasonVisible(granted = true, answer = LocationPermission.Granted))
    }

    @Test
    fun `negado una vez, un toque explicito vuelve a pedir pero sin repetir la linea`() {
        assertEquals(LocationTap.AskNow, locationTap(granted = false, answer = LocationPermission.Denied))
        assertFalse(locationReasonVisible(granted = false, answer = LocationPermission.Denied))
    }

    @Test
    fun `sin un toque nunca se pide, solo se lee solo con el permiso ya concedido`() {
        assertFalse(shouldReadWithoutTap(granted = false))
        assertTrue(shouldReadWithoutTap(granted = true))
    }

    @Test
    fun `el aviso de sin permiso desaparece cuando el permiso ya esta concedido`() {
        assertTrue(locateNoticeVisible(LocateNotice.Denied, granted = false))
        assertTrue(locateNoticeVisible(LocateNotice.DeniedForever, granted = false))
        assertFalse(locateNoticeVisible(LocateNotice.Denied, granted = true))
        assertFalse(locateNoticeVisible(LocateNotice.DeniedForever, granted = true))
        assertTrue(locateNoticeVisible(LocateNotice.NoFix, granted = true))
    }

    @Test
    fun `negado para siempre, el toque no abre dialogo y ofrece Ajustes`() {
        assertEquals(
            LocationTap.StayDeniedForever,
            locationTap(granted = false, answer = LocationPermission.DeniedForever),
        )
        assertFalse(locationReasonVisible(granted = false, answer = LocationPermission.DeniedForever))
    }

    @Test
    fun `solo esta vez, al volver sin permiso un toque nuevo vuelve a pedir y a explicar`() {
        assertEquals(LocationTap.AskNow, locationTap(granted = false, answer = LocationPermission.Granted))
        assertTrue(locationReasonVisible(granted = false, answer = LocationPermission.Granted))
    }

    @Test
    fun `el permiso concedido manda sobre una negativa anterior (lo dio desde Ajustes)`() {
        assertEquals(LocationTap.ReadNow, locationTap(granted = true, answer = LocationPermission.Denied))
        assertEquals(LocationTap.ReadNow, locationTap(granted = true, answer = LocationPermission.DeniedForever))
    }
}
