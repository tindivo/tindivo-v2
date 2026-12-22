import type { ScheduleDayRow } from '@tindivo/contracts'
import { compressImage, UPLOAD_CACHE_CONTROL, validateImageInput } from '@tindivo/images'
import { useParams, useRouter, useSearchParams } from 'next/navigation'
import { useEffect, useRef, useState } from 'react'
import { notifySuccess } from '@/components/dashboard/toast'
import { SIGN_OUT_ERROR, signOutDevice } from '@/lib/sign-out'
import { getSupabaseBrowser } from '@/lib/supabase/client'
import {
  type ItemImageUrls,
  itemImageRemovalPaths,
  publishItemImages,
  removeItemImageObjects,
} from '../lib/item-images'
import {
  acceptsTotalPricing,
  applyTotalPrices,
  currentTotals,
  grupoEditableDesdeElPlato,
  makeLocalId,
} from '../lib/utils'
import type { Category, FormData, ModifierGroup, PriceDisplay } from '../types'

export function useItemEditor() {
  const params = useParams()
  const router = useRouter()
  const searchParams = useSearchParams()

  const rawId = params.id
  const itemId = typeof rawId === 'string' ? rawId : (rawId?.[0] ?? 'nuevo')
  const isNew = itemId === 'nuevo'
  const defaultCatId = searchParams.get('cat') ?? ''

  const [ready, setReady] = useState(false)
  const [bizId, setBizId] = useState<string | null>(null)
  const [bizName, setBizName] = useState('Mi negocio')
  const [accent, setAccent] = useState('#F472B6')
  const [pendingOrders, setPendingOrders] = useState(0)
  const [cats, setCats] = useState<Category[]>([])
  const [formData, setFormData] = useState<FormData>({
    name: '',
    description: '',
    category_id: defaultCatId,
    base_price: '',
    is_available: true,
    is_compact: false,
    is_featured: false,
    image_url: null,
    badges: [],
    available_days: [],
    available_from: null,
    available_to: null,
  })
  /**
   * Horario semanal del negocio. Lo necesita la sección de disponibilidad para
   * dos cosas: proponer los atajos («solo al mediodía» sale de los turnos que el
   * negocio ya tiene) y avisar si la franja cae en un día que no abre.
   *
   * Vacío mientras carga y también si el negocio no tiene horario: las dos
   * situaciones se tratan igual —sin atajos y sin avisos— porque sin turnos no
   * hay nada que proponer ni con qué comparar.
   */
  const [schedule, setSchedule] = useState<ScheduleDayRow[]>([])
  /** Cuántos platos hay por categoría, para rotular el botón de aplicar en bloque. */
  const [catItemCounts, setCatItemCounts] = useState<Record<string, number>>({})
  const [featuredOthers, setFeaturedOthers] = useState(0)
  const [applyingToCategory, setApplyingToCategory] = useState(false)
  const [pendingImageFile, setPendingImageFile] = useState<File | null>(null)
  // Miniatura de la misma foto (D-55). Null con foto pendiente = no se pudo generar.
  const [pendingThumbFile, setPendingThumbFile] = useState<File | null>(null)
  const [imagePreview, setImagePreview] = useState<string | null>(null)
  const [imageError, setImageError] = useState<string | null>(null)
  const [imageBusy, setImageBusy] = useState(false)
  const previewUrlRef = useRef<string | null>(null)
  /**
   * "Quitar foto" solo cambia el formulario; el archivo no se toca hasta que
   * el negocio guarda. Si se borrara al pulsar el botón, quien se arrepiente y
   * sale sin guardar se quedaría con un plato apuntando a un objeto que ya no
   * existe.
   */
  const imageRemovedRef = useRef(false)
  /** Las URL que la fila publica ahora: de ahí salen los objetos a retirar al reemplazar o quitar. */
  const publishedImagesRef = useRef<ItemImageUrls>({ imageUrl: null, thumbnailUrl: null })
  const [groups, setGroups] = useState<ModifierGroup[]>([])
  const [libraryGroups, setLibraryGroups] = useState<ModifierGroup[]>([])
  const [hasUnsaved, setHasUnsaved] = useState(false)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  const pendingNavRef = useRef<string | null>(null)

  useEffect(() => {
    const supabase = getSupabaseBrowser()
    supabase.auth.getSession().then(async ({ data }) => {
      if (!data.session) {
        router.replace('/')
        return
      }

      // Filtrado por `user_id`: ver `chrome.tsx:refetchBiz`. Sin él, la cuenta
      // con rol business + admin ve todos los negocios, `maybeSingle()` falla y
      // aquí eso sacaba al editor a la portada — el síntoma más confuso de los
      // cuatro, porque parece que el plato no existe.
      const { data: biz, error } = await supabase
        .from('businesses')
        .select('id,name,accent_color')
        .eq('user_id', data.session.user.id)
        .maybeSingle()
      if (error) console.error('[item-editor] no se pudo resolver el negocio:', error.message)
      if (!biz?.id) {
        router.replace('/')
        return
      }
      setBizId(biz.id)
      setBizName(biz.name ?? 'Mi negocio')
      setAccent(biz.accent_color ? `#${biz.accent_color}` : '#F472B6')

      const { count } = await supabase
        .from('orders')
        .select('id', { count: 'exact', head: true })
        .eq('business_id', biz.id)
        .eq('status', 'pending_acceptance')
      setPendingOrders(count ?? 0)

      const [catsRes, allGroupsRes, scheduleRes, siblingsRes] = await Promise.all([
        supabase
          .from('menu_categories')
          .select('id,name')
          .eq('business_id', biz.id)
          .order('display_order'),
        supabase
          .from('menu_modifier_groups')
          .select(
            'id,name,selection_type,is_required,min_selections,max_selections,price_display,display_order,is_library',
          )
          .eq('business_id', biz.id)
          .order('display_order'),
        supabase
          .from('business_schedule')
          .select('day_of_week,is_open,shift1_start,shift1_end,shift2_start,shift2_end')
          .eq('business_id', biz.id)
          .order('day_of_week'),
        // Solo `category_id`: se usa para contar hermanos por categoría, no para
        // pintar nada. Traer el resto de columnas sería descargar el menú entero.
        supabase
          .from('menu_items')
          .select('id,category_id,is_featured')
          .eq('business_id', biz.id)
          .is('deleted_at', null),
      ])
      const loadedCats = catsRes.data ?? []
      setCats(loadedCats)
      setSchedule(scheduleRes.data ?? [])

      const counts: Record<string, number> = {}
      for (const row of siblingsRes.data ?? []) {
        counts[row.category_id] = (counts[row.category_id] ?? 0) + 1
      }
      setCatItemCounts(counts)
      // Los demás platos ya destacados: el panel no deja pasar de FEATURED_MAX_ITEMS.
      setFeaturedOthers(
        (siblingsRes.data ?? []).filter((row) => row.is_featured && row.id !== itemId).length,
      )

      const allGroupsData = allGroupsRes.data ?? []
      const allGroupIds = allGroupsData.map((g) => g.id)
      const allOptsByGroup: Record<
        string,
        {
          id: string
          name: string
          additional_price: number
          is_available: boolean
          display_order: number
        }[]
      > = {}
      const allSharedByGroup: Record<string, number> = {}

      if (allGroupIds.length > 0) {
        const [{ data: allOpts }, { data: allSharedLinks }] = await Promise.all([
          supabase
            .from('menu_modifier_options')
            .select('id,group_id,name,additional_price,is_available,display_order')
            .in('group_id', allGroupIds)
            .order('display_order'),
          supabase
            .from('menu_item_modifier_groups')
            .select('group_id,item_id')
            .in('group_id', allGroupIds),
        ])

        for (const opt of allOpts ?? []) {
          const list = allOptsByGroup[opt.group_id] ?? []
          list.push({
            id: opt.id,
            name: opt.name,
            additional_price: Number(opt.additional_price ?? 0),
            is_available: opt.is_available,
            display_order: opt.display_order,
          })
          allOptsByGroup[opt.group_id] = list
        }

        for (const link of allSharedLinks ?? []) {
          allSharedByGroup[link.group_id] = (allSharedByGroup[link.group_id] ?? 0) + 1
        }
      }

      /**
       * TODOS los grupos del negocio, sin filtrar.
       *
       * No se filtra aquí porque esta lista hace DOS trabajos, y solo uno de
       * ellos quiere la biblioteca: más abajo se usa como mapa `id -> grupo`
       * para resolver los grupos que ya tiene ESTE plato. Si se filtrara,
       * los grupos propios del plato —que por definición no son de biblioteca—
       * no se encontrarían en el mapa y desaparecerían del editor al abrirlo.
       */
      const parsedAllGroups: ModifierGroup[] = allGroupsData.map((g) => ({
        id: g.id,
        localId: g.id,
        name: g.name,
        selection_type: g.selection_type as 'single' | 'multi',
        is_required: g.is_required,
        min_selections: g.min_selections,
        max_selections: g.max_selections,
        price_display: (g.price_display as PriceDisplay | null) ?? 'delta',
        display_order: g.display_order,
        isExpanded: false,
        sharedWith: allSharedByGroup[g.id] ?? 0,
        isLibrary: g.is_library,
        options: (allOptsByGroup[g.id] ?? []).map((o) => ({
          id: o.id,
          localId: o.id,
          name: o.name,
          additional_price: o.additional_price,
          is_available: o.is_available,
          display_order: o.display_order,
        })),
      }))

      /**
       * El buscador SOLO ofrece la biblioteca.
       *
       * Sin este filtro, «Vincular grupo de Extras» le abre al negocio todos
       * sus grupos: a Pizza Priamo, 43 de los que ninguno se pensó para
       * reutilizar —los 68 grupos que hay en prod entre los cuatro negocios
       * están cada uno en un solo plato—. Un buscador que devuelve ruido se
       * deja de usar a la segunda.
       */
      setLibraryGroups(parsedAllGroups.filter((g) => g.isLibrary))

      if (!isNew) {
        const { data: item } = await supabase
          .from('menu_items')
          .select(
            'id,name,description,category_id,base_price,is_available,is_compact,is_featured,image_url,thumbnail_url,badges,available_days,available_from,available_to',
          )
          .eq('id', itemId)
          .eq('business_id', biz.id)
          .is('deleted_at', null)
          .maybeSingle()

        if (!item) {
          router.replace('/menu')
          return
        }

        publishedImagesRef.current = {
          imageUrl: item.image_url ?? null,
          thumbnailUrl: item.thumbnail_url ?? null,
        }
        setFormData({
          name: item.name,
          description: item.description ?? '',
          category_id: item.category_id,
          base_price: Number(item.base_price).toFixed(2),
          is_available: item.is_available,
          is_compact: item.is_compact,
          is_featured: item.is_featured,
          image_url: item.image_url ?? null,
          badges: item.badges ?? [],
          // `available_days` es `smallint[]`: null en la DB = sin restricción, y
          // aquí se representa con el array vacío para que el formulario no
          // tenga que distinguir dos formas del mismo «todos los días».
          available_days: item.available_days ?? [],
          available_from: item.available_from ?? null,
          available_to: item.available_to ?? null,
        })

        const { data: junctions } = await supabase
          .from('menu_item_modifier_groups')
          .select('group_id,display_order')
          .eq('item_id', itemId)
          .order('display_order')

        if (junctions && junctions.length > 0) {
          // Sobre TODOS los grupos, no sobre los de biblioteca: los propios de
          // este plato tienen `is_library = false` y aquí tienen que aparecer.
          const itemGroupMap = new Map(parsedAllGroups.map((g) => [g.id, g]))
          const loadedGroups: ModifierGroup[] = junctions.flatMap((j) => {
            const g = itemGroupMap.get(j.group_id)
            if (!g) return []
            return [
              {
                ...g,
                localId: g.id,
                display_order: j.display_order,
                sharedWith: Math.max(0, (allSharedByGroup[g.id] ?? 0) - 1),
                options: g.options.map((o) => ({ ...o, localId: o.id })),
              },
            ]
          })

          if (loadedGroups[0]) {
            loadedGroups[0] = { ...loadedGroups[0], isExpanded: true }
          }

          setGroups(loadedGroups)
        }
      } else {
        if (defaultCatId && loadedCats.some((c) => c.id === defaultCatId)) {
          setFormData((prev) => ({ ...prev, category_id: defaultCatId }))
        } else if (loadedCats.length > 0) {
          setFormData((prev) => ({ ...prev, category_id: loadedCats[0]?.id ?? '' }))
        }
      }

      setReady(true)
    })
  }, [router, itemId, isNew, defaultCatId])

  function patchForm(patch: Partial<FormData>) {
    setFormData((prev) => ({ ...prev, ...patch }))
    setHasUnsaved(true)
  }

  function patchGroup(localId: string, patch: Partial<ModifierGroup>) {
    setGroups((prev) =>
      prev.map((g) => {
        if (g.localId !== localId) return g
        const next = { ...g, ...patch }
        // Cambiar la regla a "opcional" o a "elegir varios" deja el modo
        // "precio total" sin sentido, así que vuelve solo a recargos. Los
        // deltas guardados no se tocan: lo que el cliente paga no cambia,
        // solo cómo se escribe.
        if (next.price_display === 'total' && !acceptsTotalPricing(next)) {
          next.price_display = 'delta'
        }
        return next
      }),
    )
    setHasUnsaved(true)
  }

  /**
   * El precio base vive en `formData` y los deltas en `groups`, así que
   * cualquier edición en modo "precio total" mueve los dos estados a la vez.
   */
  function applyTotals(group: ModifierGroup, totals: Map<string, number>) {
    const fallbackBase = Number.parseFloat(formData.base_price) || 0
    const { basePrice, group: next } = applyTotalPrices(group, totals, fallbackBase)
    setGroups((prev) => prev.map((g) => (g.localId === group.localId ? next : g)))
    setFormData((f) => ({ ...f, base_price: basePrice.toFixed(2) }))
    setHasUnsaved(true)
  }

  function setGroupPriceDisplay(localId: string, mode: PriceDisplay) {
    const group = groups.find((g) => g.localId === localId)
    if (!group) return
    if (mode !== 'total') {
      patchGroup(localId, { price_display: 'delta' })
      return
    }
    // Al encender el switch, los precios finales que ya cobraba el plato se
    // quedan tal cual; lo único que se renormaliza es el reparto entre precio
    // base y deltas. Si el plato estaba mal cargado (base 13 + "Pequeña" +13),
    // aquí se hace visible el precio real que estaba pagando el cliente: 26.
    const base = Number.parseFloat(formData.base_price) || 0
    applyTotals({ ...group, price_display: 'total' }, currentTotals(base, group))
  }

  function toggleGroupExpand(localId: string) {
    setGroups((prev) =>
      prev.map((g) => (g.localId === localId ? { ...g, isExpanded: !g.isExpanded } : g)),
    )
  }

  function deleteGroup(localId: string) {
    setGroups((prev) => prev.map((g) => (g.localId === localId ? { ...g, isDeleted: true } : g)))
    setHasUnsaved(true)
  }

  function addGroup() {
    const newGroup: ModifierGroup = {
      id: '',
      localId: makeLocalId(),
      name: '',
      selection_type: 'single',
      is_required: true,
      min_selections: 1,
      max_selections: 1,
      price_display: 'delta',
      display_order: groups.filter((g) => !g.isDeleted).length,
      options: [],
      isNew: true,
      isExpanded: true,
    }
    setGroups((prev) => [...prev, newGroup])
    setHasUnsaved(true)
  }

  function linkLibraryGroup(libGroup: ModifierGroup) {
    const existing = groups.find((g) => g.id === libGroup.id && !g.isDeleted)
    if (existing) {
      setGroups((prev) => prev.map((g) => (g.id === libGroup.id ? { ...g, isExpanded: true } : g)))
      return
    }
    const newGroup: ModifierGroup = {
      ...libGroup,
      localId: makeLocalId(),
      isNew: false,
      isExpanded: true,
      display_order: groups.filter((g) => !g.isDeleted).length,
      options: libGroup.options.map((o) => ({ ...o, localId: makeLocalId() })),
    }
    setGroups((prev) => [...prev, newGroup])
    setHasUnsaved(true)
  }

  /**
   * Sube un grupo propio del plato a la biblioteca de Extras.
   *
   * Este es el único camino por el que la biblioteca se llena, y por eso está
   * aquí y no en un formulario de alta: al CREAR un grupo el dueño todavía no
   * sabe si lo va a reutilizar —en prod hay once grupos «Salsas» con seis
   * contenidos distintos, y cuatro «Parte» con cuatro—, así que preguntárselo
   * entonces le pide una predicción. Cuando ya tiene el grupo montado y quiere
   * el mismo en otro plato, la respuesta la sabe.
   *
   * Escribe directo en vez de esperar al guardado del plato: es un cambio de
   * una columna que no depende de nada más del formulario, y si esperase el
   * dueño tendría que guardar el plato para poder vincular el grupo en otro,
   * que es justo lo que acaba de decir que quiere hacer.
   */
  async function promoteGroupToLibrary(groupLocalId: string) {
    const g = groups.find((x) => x.localId === groupLocalId)
    if (!g?.id || g.isNew) return

    const { error } = await getSupabaseBrowser()
      .from('menu_modifier_groups')
      .update({ is_library: true })
      .eq('id', g.id)

    if (error) {
      setSaveError(`No se pudo subir "${g.name}" a Extras: ${error.message}`)
      return
    }

    setGroups((prev) =>
      prev.map((x) => (x.localId === groupLocalId ? { ...x, isLibrary: true } : x)),
    )
    setLibraryGroups((prev) =>
      prev.some((x) => x.id === g.id) ? prev : [...prev, { ...g, isLibrary: true }],
    )
  }

  function addOptionToGroup(groupLocalId: string) {
    setGroups((prev) =>
      prev.map((g) => {
        if (g.localId !== groupLocalId) return g
        const newOpt = {
          id: '',
          localId: makeLocalId(),
          name: '',
          additional_price: 0,
          is_available: true,
          display_order: g.options.filter((o) => !o.isDeleted).length,
          isNew: true,
        }
        return { ...g, options: [...g.options, newOpt] }
      }),
    )
    setHasUnsaved(true)
  }

  function deleteOption(groupLocalId: string, optLocalId: string) {
    const group = groups.find((g) => g.localId === groupLocalId)
    const marked = group && {
      ...group,
      options: group.options.map((o) => (o.localId === optLocalId ? { ...o, isDeleted: true } : o)),
    }

    // Borrar la opción más barata de un grupo de precio total sube el precio
    // base del plato: si no se recalculara, el "Desde S/ 13" seguiría vivo sin
    // ninguna pizza de 13.
    if (marked && group.price_display === 'total') {
      const totals = currentTotals(Number.parseFloat(formData.base_price) || 0, group)
      totals.delete(optLocalId)
      applyTotals(marked, totals)
      return
    }

    setGroups((prev) =>
      prev.map((g) => {
        if (g.localId !== groupLocalId) return g
        return {
          ...g,
          options: g.options.map((o) => (o.localId === optLocalId ? { ...o, isDeleted: true } : o)),
        }
      }),
    )
    setHasUnsaved(true)
  }

  /**
   * En modo "precio total", `patch.additional_price` NO es un delta: es el
   * precio final que la cajera acaba de escribir. Se traduce aquí, en el único
   * sitio que ve a la vez el grupo entero y el precio base.
   */
  function changeOption(
    groupLocalId: string,
    optLocalId: string,
    patch: Partial<{ name: string; additional_price: number; is_available: boolean }>,
  ) {
    const group = groups.find((g) => g.localId === groupLocalId)
    if (group && group.price_display === 'total' && patch.additional_price !== undefined) {
      const totals = currentTotals(Number.parseFloat(formData.base_price) || 0, group)
      totals.set(optLocalId, patch.additional_price)
      const { additional_price: _typedTotal, ...rest } = patch
      applyTotals(
        {
          ...group,
          options: group.options.map((o) => (o.localId === optLocalId ? { ...o, ...rest } : o)),
        },
        totals,
      )
      return
    }

    setGroups((prev) =>
      prev.map((g) => {
        if (g.localId !== groupLocalId) return g
        return {
          ...g,
          options: g.options.map((o) => (o.localId === optLocalId ? { ...o, ...patch } : o)),
        }
      }),
    )
    setHasUnsaved(true)
  }

  function moveOption(groupLocalId: string, optLocalId: string, dir: -1 | 1) {
    setGroups((prev) =>
      prev.map((g) => {
        if (g.localId !== groupLocalId) return g
        const opts = [...g.options]
        const idx = opts.findIndex((o) => o.localId === optLocalId)
        if (idx < 0) return g
        let j = idx + dir
        while (j >= 0 && j < opts.length && opts[j]?.isDeleted) j += dir
        const a = opts[idx]
        const b = opts[j]
        if (j < 0 || j >= opts.length || !a || !b) return g
        opts[idx] = b
        opts[j] = a
        return { ...g, options: opts }
      }),
    )
    setHasUnsaved(true)
  }

  function moveGroupUp(index: number) {
    const visible = groups.filter((g) => !g.isDeleted)
    if (index === 0) return
    const above = visible[index - 1]
    const curr = visible[index]
    if (!above || !curr) return
    setGroups((prev) =>
      prev
        .map((g) => {
          if (g.localId === above.localId) return { ...g, display_order: curr.display_order }
          if (g.localId === curr.localId) return { ...g, display_order: above.display_order }
          return g
        })
        .sort((a, b) => a.display_order - b.display_order),
    )
    setHasUnsaved(true)
  }

  function moveGroupDown(index: number) {
    const visible = groups.filter((g) => !g.isDeleted)
    if (index >= visible.length - 1) return
    const below = visible[index + 1]
    const curr = visible[index]
    if (!below || !curr) return
    setGroups((prev) =>
      prev
        .map((g) => {
          if (g.localId === below.localId) return { ...g, display_order: curr.display_order }
          if (g.localId === curr.localId) return { ...g, display_order: below.display_order }
          return g
        })
        .sort((a, b) => a.display_order - b.display_order),
    )
    setHasUnsaved(true)
  }

  /**
   * Revoca el objectURL anterior antes de soltar el nuevo. Sin esto cada
   * "Reemplazar" dejaba una foto entera retenida en memoria hasta recargar la
   * página, y aquí se reemplaza mucho desde el celular.
   */
  function replacePreview(next: string | null) {
    if (previewUrlRef.current) URL.revokeObjectURL(previewUrlRef.current)
    previewUrlRef.current = next
    setImagePreview(next)
  }

  async function onPickImage(file: File) {
    const err = validateImageInput(file)
    if (err) {
      setImageError(err)
      return
    }
    setImageError(null)
    setImageBusy(true)
    try {
      // Se comprime al elegir, no al guardar: el preview enseña exactamente la
      // imagen que verá el cliente, y el botón "Guardar" no se queda colgado.
      // La grande y la miniatura salen de la MISMA foto original. Si falla la
      // miniatura, la grande sigue su camino y el plato se guarda sin ella.
      const [optimized, thumb] = await Promise.all([
        compressImage(file, 'product'),
        compressImage(file, 'menu-thumb').catch((thumbErr: unknown) => {
          console.error('[item-editor] no se pudo generar la miniatura:', thumbErr)
          return null
        }),
      ])
      // Si quitó la foto y acto seguido eligió otra, el guardado publica la
      // nueva y retira la anterior (la fila sigue apuntando a ella hasta entonces).
      imageRemovedRef.current = false
      setPendingImageFile(optimized)
      setPendingThumbFile(thumb)
      replacePreview(URL.createObjectURL(optimized))
      setHasUnsaved(true)
    } catch (err) {
      setImageError(err instanceof Error ? err.message : 'No pudimos procesar la imagen.')
    } finally {
      setImageBusy(false)
    }
  }

  function onClearImage() {
    if (formData.image_url) imageRemovedRef.current = true
    setPendingImageFile(null)
    setPendingThumbFile(null)
    replacePreview(null)
    setImageError(null)
    setFormData((f) => ({ ...f, image_url: null }))
    setHasUnsaved(true)
  }

  async function save(): Promise<boolean> {
    if (!bizId) return false
    setSaving(true)
    setSaveError(null)
    const supabase = getSupabaseBrowser()

    try {
      const priceVal = Number.parseFloat(formData.base_price)
      if (Number.isNaN(priceVal) || priceVal < 0) {
        setSaveError('El precio base debe ser un número válido.')
        setSaving(false)
        return false
      }
      if (!formData.name.trim()) {
        setSaveError('El nombre del plato es obligatorio.')
        setSaving(false)
        return false
      }

      let savedItemId = isNew ? '' : itemId
      if (isNew) {
        const { data: newItem, error: insertErr } = await supabase
          .from('menu_items')
          .insert({
            business_id: bizId,
            category_id: formData.category_id,
            name: formData.name.trim(),
            description: formData.description.trim() || null,
            base_price: priceVal,
            is_available: formData.is_available,
            is_compact: formData.is_compact,
            is_featured: formData.is_featured,
            badges: formData.badges,
            display_order: 9999,
            // Los tres a la vez: las tres columnas son UNA sola franja, y
            // guardar media dejaria un estado que la regla trata como «sin
            // hora» sin que nadie lo haya pedido. El array vacio se guarda
            // como null, que es lo que la DB entiende por «todos los dias».
            available_days: formData.available_days.length > 0 ? formData.available_days : null,
            available_from: formData.available_from,
            available_to: formData.available_to,
          })
          .select('id')
          .single()
        if (insertErr || !newItem) {
          setSaveError(insertErr?.message ?? 'Error al crear el plato.')
          setSaving(false)
          return false
        }
        savedItemId = newItem.id
      } else {
        const { error: updateErr } = await supabase
          .from('menu_items')
          .update({
            category_id: formData.category_id,
            name: formData.name.trim(),
            description: formData.description.trim() || null,
            base_price: priceVal,
            is_available: formData.is_available,
            is_compact: formData.is_compact,
            is_featured: formData.is_featured,
            badges: formData.badges,
            // Con foto nueva pendiente, las columnas no se tocan aquí: las cambia
            // de una vez la publicación (más abajo), nunca foto de una y miniatura
            // de otra. Sin foto, la miniatura no puede quedar apuntando a la anterior.
            image_url: pendingImageFile ? undefined : formData.image_url,
            thumbnail_url: pendingImageFile || formData.image_url !== null ? undefined : null,
            // Los tres a la vez: las tres columnas son UNA sola franja, y
            // guardar media dejaria un estado que la regla trata como «sin
            // hora» sin que nadie lo haya pedido. El array vacio se guarda
            // como null, que es lo que la DB entiende por «todos los dias».
            available_days: formData.available_days.length > 0 ? formData.available_days : null,
            available_from: formData.available_from,
            available_to: formData.available_to,
          })
          .eq('id', itemId)
          .eq('business_id', bizId)
        if (updateErr) {
          setSaveError(updateErr.message)
          setSaving(false)
          return false
        }
      }

      if (pendingImageFile) {
        const uploaded = await publishItemImages(
          supabase.storage,
          (urls) =>
            supabase
              .from('menu_items')
              .update({ image_url: urls.imageUrl, thumbnail_url: urls.thumbnailUrl })
              .eq('id', savedItemId)
              .eq('business_id', bizId),
          {
            bizId,
            itemId: savedItemId,
            full: pendingImageFile,
            thumb: pendingThumbFile,
            cacheControl: UPLOAD_CACHE_CONTROL,
            version: Date.now(),
            previous: publishedImagesRef.current,
          },
        )
        if (!uploaded.ok) {
          setSaveError(uploaded.message)
          setSaving(false)
          return false
        }
        if (uploaded.thumbnailError) {
          console.error('[item-editor] el plato se guarda sin miniatura:', uploaded.thumbnailError)
        }
        publishedImagesRef.current = {
          imageUrl: uploaded.imageUrl,
          thumbnailUrl: uploaded.thumbnailUrl,
        }
        imageRemovedRef.current = false
        setFormData((f) => ({ ...f, image_url: uploaded.imageUrl }))
        setPendingImageFile(null)
        setPendingThumbFile(null)
        replacePreview(null)
      } else if (imageRemovedRef.current) {
        // La fila ya guardó `image_url: null` más arriba, así que los objetos se
        // quedaron sin quien los referencie. Se van ahora.
        await removeItemImageObjects(
          supabase.storage,
          itemImageRemovalPaths(bizId, publishedImagesRef.current),
        )
        publishedImagesRef.current = { imageUrl: null, thumbnailUrl: null }
        imageRemovedRef.current = false
      }

      for (let i = 0; i < groups.length; i++) {
        const g = groups[i]
        if (!g) continue

        // Mismo predicado que usa la card para pintarse de solo lectura, para
        // que la UI y el guardado no puedan discrepar.
        const loUsanOtrosPlatos = !grupoEditableDesdeElPlato(g)

        if (g.isDeleted) {
          if (g.id) {
            // Quitar el grupo de ESTE plato es desenlazarlo, no borrarlo. Un
            // grupo puede vivir en varios platos (se arma desde el panel de
            // Extras), así que el DELETE de antes se llevaba las salsas de
            // todos los demás sin avisar. Solo se borra la fila si el plato
            // era el último que la usaba, para no dejar basura en la
            // biblioteca cuando el grupo era exclusivo.
            await supabase
              .from('menu_item_modifier_groups')
              .delete()
              .eq('group_id', g.id)
              .eq('item_id', savedItemId)

            const { count, error: countErr } = await supabase
              .from('menu_item_modifier_groups')
              .select('item_id', { count: 'exact', head: true })
              .eq('group_id', g.id)
            if (!countErr && count === 0) {
              await supabase.from('menu_modifier_options').delete().eq('group_id', g.id)
              await supabase.from('menu_modifier_groups').delete().eq('id', g.id)
            }
          }
          continue
        }

        let groupId = g.id
        if (g.isNew || !g.id) {
          const { data: newGroup, error: gErr } = await supabase
            .from('menu_modifier_groups')
            .insert({
              business_id: bizId,
              name: g.name.trim() || 'Grupo',
              selection_type: g.selection_type,
              is_required: g.is_required,
              min_selections: g.min_selections,
              max_selections: g.max_selections,
              price_display: g.price_display,
              display_order: g.display_order,
              // Nace propio del plato. Sube a la biblioteca cuando el dueño lo
              // decida, no cuando lo cree: al crearlo todavía no sabe si lo va a
              // reutilizar, y si se le pregunta marcará «sí» por si acaso.
              is_library: g.isLibrary ?? false,
            })
            .select('id')
            .single()
          if (gErr || !newGroup) {
            setSaveError(
              gErr?.message ?? `No se pudo guardar el grupo "${g.name.trim() || 'Grupo'}".`,
            )
            setSaving(false)
            return false
          }
          groupId = newGroup.id

          await supabase.from('menu_item_modifier_groups').insert({
            item_id: savedItemId,
            group_id: groupId,
            display_order: i,
          })
        } else {
          // `menu_modifier_groups` y `menu_modifier_options` son del NEGOCIO, no
          // del plato: si otros platos usan este grupo, escribir aquí les cambia
          // el suyo. La card ya lo pinta de solo lectura, pero el corte tiene que
          // estar TAMBIÉN aquí — la UI evita que alguien escriba, esto evita que
          // se guarde si el estado llegara editado por otra vía.
          //
          // Lo que sí se sigue haciendo abajo es el enlace y el orden, que viven
          // en la tabla puente y son de este plato.
          if (!loUsanOtrosPlatos) {
            const { error: gUpdErr } = await supabase
              .from('menu_modifier_groups')
              .update({
                name: g.name.trim() || 'Grupo',
                selection_type: g.selection_type,
                is_required: g.is_required,
                min_selections: g.min_selections,
                max_selections: g.max_selections,
                price_display: g.price_display,
                display_order: g.display_order,
              })
              .eq('id', groupId)
            if (gUpdErr) {
              setSaveError(gUpdErr.message)
              setSaving(false)
              return false
            }
          }

          // Verificar si ya está enlazado a este plato o si es una nueva vinculación
          const { data: existingLink } = await supabase
            .from('menu_item_modifier_groups')
            .select('item_id')
            .eq('item_id', savedItemId)
            .eq('group_id', groupId)
            .maybeSingle()

          if (!existingLink) {
            await supabase.from('menu_item_modifier_groups').insert({
              item_id: savedItemId,
              group_id: groupId,
              display_order: i,
            })
          } else {
            await supabase
              .from('menu_item_modifier_groups')
              .update({ display_order: i })
              .eq('item_id', savedItemId)
              .eq('group_id', groupId)
          }
        }

        // Las opciones son del grupo, y el grupo es del negocio. En un grupo
        // compartido, borrar una opción aquí la borraba del menú entero: el
        // `delete` de abajo va por `id` de opción, sin contar referencias ni
        // preguntar. Quitar «ají» desde una hamburguesa se lo quitaba a los
        // otros seis platos que usan «Cremas».
        if (loUsanOtrosPlatos) continue

        for (let j = 0; j < g.options.length; j++) {
          const opt = g.options[j]
          if (!opt) continue

          if (opt.isDeleted) {
            if (opt.id) {
              await supabase.from('menu_modifier_options').delete().eq('id', opt.id)
            }
            continue
          }

          if (opt.isNew || !opt.id) {
            await supabase.from('menu_modifier_options').insert({
              group_id: groupId,
              name: opt.name.trim() || 'Opción',
              additional_price: opt.additional_price,
              is_available: opt.is_available,
              display_order: j,
            })
          } else {
            await supabase
              .from('menu_modifier_options')
              .update({
                name: opt.name.trim() || 'Opción',
                additional_price: opt.additional_price,
                is_available: opt.is_available,
                display_order: j,
              })
              .eq('id', opt.id)
          }
        }
      }

      setHasUnsaved(false)
      setSaving(false)
      return true
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : 'Error desconocido')
      setSaving(false)
      return false
    }
  }

  async function handleSave(): Promise<boolean> {
    const ok = await save()
    if (!ok) return false
    notifySuccess(isNew ? 'Plato creado' : 'Plato guardado')
    if (isNew) router.replace('/menu')
    return true
  }

  /**
   * Retira el plato de la carta sin borrar la fila: las líneas de pedido
   * apuntan a ella y `customer_order_items.menu_item_id` es NO ACTION, así que
   * un DELETE real reventaría en cuanto el plato se hubiera vendido una vez.
   *
   * Los grupos de modificadores no se tocan. Si se borrasen, un plato que
   * vuelve a la carta volvería sin sus opciones.
   */
  async function handleDeleteItem() {
    if (!bizId || isNew) return
    setSaving(true)
    const supabase = getSupabaseBrowser()

    const { error: delErr } = await supabase
      .from('menu_items')
      .update({ deleted_at: new Date().toISOString(), image_url: null, thumbnail_url: null })
      .eq('id', itemId)
      .eq('business_id', bizId)

    if (delErr) {
      setSaveError(`No se pudo eliminar el plato: ${delErr.message}`)
      setSaving(false)
      return
    }

    // La foto va después y sin bloquear: el plato ya está fuera de la carta,
    // y un archivo que sobra molesta menos que un error en la cara de la
    // cajera por algo que, para ella, ya salió bien.
    await removeItemImageObjects(
      supabase.storage,
      itemImageRemovalPaths(bizId, publishedImagesRef.current),
    )

    router.replace('/menu')
  }

  function handleBack() {
    if (hasUnsaved) {
      pendingNavRef.current = '/menu'
    } else {
      router.push('/menu')
    }
  }

  async function handleSaveAndExit() {
    const ok = await save()
    if (ok) {
      notifySuccess(isNew ? 'Plato creado' : 'Plato guardado')
      router.push('/menu')
    }
  }

  function handleDiscard() {
    router.push('/menu')
  }

  async function signOut() {
    if ((await signOutDevice()) === 'ok') router.replace('/')
    else alert(SIGN_OUT_ERROR)
  }

  /**
   * APLICA LA FRANJA DEL PLATO ABIERTO A TODOS LOS DE SU CATEGORÍA.
   *
   * Es la diferencia entre configurar la carta de mediodía de La Florencia en
   * dos gestos y en trece. Sus 13 platos de mediodía viven en dos categorías
   * enteras (`PESCADOS Y MARISCOS` y `RECOMENDACIÓN DEL CHEF`), así que la
   * categoría es la unidad natural del trabajo.
   *
   * Escribe SOLO las tres columnas de franja: ni precios, ni nombres, ni
   * `is_available`. Un botón que tocara de más sería intocable.
   *
   * No incluye el plato abierto (lo guarda `handleSave` con el resto del
   * formulario), y por eso no exige haber guardado antes: la franja se aplica
   * tal como está en pantalla.
   */
  async function applyToCategory(): Promise<boolean> {
    if (!bizId || !formData.category_id) return false
    setApplyingToCategory(true)
    const supabase = getSupabaseBrowser()
    const { error, count } = await supabase
      .from('menu_items')
      .update(
        {
          available_days: formData.available_days.length > 0 ? formData.available_days : null,
          available_from: formData.available_from,
          available_to: formData.available_to,
        },
        { count: 'exact' },
      )
      .eq('business_id', bizId)
      .eq('category_id', formData.category_id)
      .is('deleted_at', null)
    setApplyingToCategory(false)
    if (error) {
      setSaveError(`No se pudo aplicar la franja a la categoría: ${error.message}`)
      return false
    }
    // `count` y no el número que rotulaba el botón: un UPDATE sin policy que
    // case devuelve 204 con cero filas tocadas, y entonces el aviso de éxito
    // mentiría. Lo que se anuncia es lo que la DB dice que cambió.
    notifySuccess(`Franja aplicada a ${count ?? 0} plato${count === 1 ? '' : 's'}`)
    return true
  }

  return {
    ready,
    isNew,
    itemId,
    bizId,
    bizName,
    accent,
    pendingOrders,
    cats,
    formData,
    schedule,
    catItemCounts,
    featuredOthers,
    applyingToCategory,
    applyToCategory,
    groups,
    libraryGroups,
    hasUnsaved,
    saving,
    saveError,
    imagePreview,
    imageError,
    imageBusy,
    pendingNavRef,
    patchForm,
    patchGroup,
    setGroupPriceDisplay,
    toggleGroupExpand,
    deleteGroup,
    addGroup,
    linkLibraryGroup,
    promoteGroupToLibrary,
    addOptionToGroup,
    deleteOption,
    changeOption,
    moveOption,
    moveGroupUp,
    moveGroupDown,
    onPickImage,
    onClearImage,
    handleSave,
    handleDeleteItem,
    handleBack,
    handleSaveAndExit,
    handleDiscard,
    signOut,
  }
}
