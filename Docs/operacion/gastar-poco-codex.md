# Cómo gastar poco Codex

> Verificado: 2026-12-28 · entorno: Windows de Jesús, plan Plus, `codex-cli 0.162.0`, `gpt-6.1-sol` · Medido en los
> ocho lotes ya auditados de la Ronda 1 de `2026-12-27-version-final-e`

Cómo preparar y lanzar una auditoría para que gaste menos cuota **sin revisar menos**. Lo que Codex tiene que revisar,
las rondas, la firma y el control de alcance los fija [`codex-auditor.md`](codex-auditor.md); si algo de aquí lo
contradice, manda el protocolo.

## En qué se va la cuota

Codex trabaja por **pasos**: en cada uno pide una o varias lecturas, y cada paso vuelve a mandar la conversación entera.
Un lote de la Ronda 1 gastó de 31 a 57 créditos (media, 47):

| Parte | Del gasto | Qué la baja |
| --- | --- | --- |
| Volver a mandar lo anterior en cada paso | 46 % | Menos pasos: varias lecturas en paralelo en el mismo paso |
| Texto que entra por primera vez (encargo y lecturas) | 39 % | No repetir; pedir solo lo que falta |
| Lo que Codex razona y escribe | 14 % | El esfuerzo; por eso `medium` ahorra poco |

- El mismo tamaño de encargo (415 KB) costó 31 créditos con 19 pasos y de 45 a 57 con 34 a 43 pasos.
- La herramienta **recorta por el medio** toda salida de más de 10 000 tokens (unos 25 KB). Pasó en 101 comandos de ocho
  lotes, y lo recortado hubo que pedirlo otra vez.
- Dos lotes a la vez se cortan entre sí al llegar al 100 %. Dos cortes dobles costaron unos 8 puntos semanales sin
  ningún veredicto.

**Equivalencias medidas:** 1 punto de la ventana de 5 horas ≈ 2 créditos; 1 punto semanal ≈ 11,8 créditos. Una ventana
de 5 horas da para unos cuatro lotes. Cambian si cambia el plan, el modelo o la tarifa: vuelve a medirlas.

**Límite medido el 2026-12-28:** el primer lote lanzado con las tandas de abajo (C3) no gastó menos: 69 créditos, con 52
pasos y 114 comandos, cuando se preveían 33. Codex repitió lecturas aunque el encargo le pedía no hacerlo. Trata las
previsiones como un mínimo y deja margen. Jesús reserva la cuota para su trabajo: si la semanal pasa del 40 % usado, no se
lanza Codex y se sigue §10 (auditor Opus limpio, que no es firma).

## Antes de sellar el encargo

1. **Pega el código que Codex tiene que leer sí o sí**, hasta unos 415 KB por encargo. Quitarlo para que lo lea él no
   ahorra: lo lee igual, y con más pasos.
2. **Lo que no cabe, dáselo en tandas:** comandos ya escritos, de 23 000 bytes como mucho, siete por paso. Los arma
   `_herramientas/tandas_codex.py`.
3. **Forma de cada lectura:** `rg --heading -n . 'a' 'b'` para varios archivos, y
   `Get-Content -Encoding UTF8 -LiteralPath 'x' | Select-Object -Skip N -First M` para un tramo. Sin `-Encoding UTF8`
   se rompen las tildes y Codex relee.
4. **Huellas:** un solo comando que liste las que no coinciden, no todas.
5. **Inventario** agrupado por carpeta, sin repetir la ruta completa en cada línea.
6. **Dile que no relea** lo pegado ni lo ya leído. No le pongas tope de pasos ni de lecturas: eso baja el rigor.
7. **Prevén los falsos positivos del control de alcance:** ningún patrón empieza por `/` y ninguno busca comentarios.
   Cada uno invalida una ronda entera.

## Rondas 2 y 3

- El encargo lleva **solo el delta** (§13.4): puntos abiertos con su respuesta, diff de los archivos de ese lote,
  evidencia de ese lote y las rutas que Codex declaró sin leer. De 15 a 235 KB, según el diff. El diff no se recorta.
- **Se reanuda el mismo hilo** (§12.2). No es barato: si pasó tiempo, se vuelve a pagar todo lo anterior como texto
  nuevo. Reanudar costó de 17 a 41 créditos en hilos más cortos que los de ahora (ciclo -d). Hazlo en cuanto el delta esté listo:
  a las 5 horas alguna vez salió en caché; a los dos o tres días, nunca.
- Si al armarlo avisa de que el hilo pasaría de 475 mil tokens, Codex resumirá lo anterior a mitad de ronda. Díselo a
  Jesús antes de lanzar.

## Esfuerzo

Lo decide la tabla de §12.2, no la cuota. En la práctica:

- **`high`**: Ronda 1 con dinero, permisos, SQL o carreras; Ronda 2 o 3 con algo ALTO o BLOQUEANTE abierto, o con SQL
  en el delta.
- **`medium`**: Ronda 1 acotada, sin concurrencia ni criptografía; Ronda 2 o 3 con varios hallazgos menores. Ahorra
  como mucho un 5 %.
- **`low`**: solo el caso de cinco líneas y un único hallazgo.
- El modelo **no se cambia a mitad de una entrega**. `gpt-6.3-astra` cuesta cuatro veces más créditos por
  token, aunque el plan Plus estima casi los mismos mensajes que con 6.1 Sol: sin medirlo, no se da por más barato. Pide
  además una CLI cuyo control de alcance aún no está firmado (§13.1 bis).

## Lanzar

Todo está en `tindivo-auditorias/_herramientas/`, fuera del repo. Siempre **en serie**:

```bash
python -I -X utf8 cuota-codex.py leer                          # cuánto queda y a qué hora se reinicia
bash lanzar_serie.sh --comprobar <expediente> 02 AD AI         # controles y si cabe; no gasta
WT=<worktree> bash lanzar_serie.sh <expediente> 02 AD AI       # lanza uno tras otro
python -I -X utf8 cuota-codex.py resumen <expediente>          # lo gastado, por lote y ronda
```

Cada lote necesita `NN-encargo.md`, `NN-sello.sha256` y `NN-previsto.json`
(`{"esfuerzo": "high", "creditos": 47, "candidato": "<commit>"}`). Sin una previsión mejor, usa la media de la ronda
anterior. El lanzador no arranca un lote que no cabe, anota cada uno en `debate/gasto-codex.tsv` y sale con 3 (cuota de
5 horas) o 4 (semanal), diciendo la hora de reinicio.

La cuota sale de los `rate_limits` que Codex deja en `~/.codex/sessions`; de esa carpeta no se lee nada más. Solo ve lo
gastado en esta máquina: si Codex se usó en otro sitio, míralo en `/status`.

Los guiones de `2026-12-27-version-final-e/scripts/r2/` sirven de modelo para la Ronda 2 por lotes: `congelar-r2.sh`,
`armar-r2.py --plantilla`, `armar-r2.py`, `probar-tandas-r2.py`. Se ensayan sin gastar con `ensayo.sh` y
`probar-lanzador.sh`.

## Si se corta por cuota

1. No lances nada más. Guarda los `NN-codex.*` en `cortado-por-cuota-NN-1/`; no los borres.
2. Mira si Codex llegó a evaluar algo. Si no, §9 permite **un** reintento técnico. Si sí, o no se sabe, la ronda cuenta
   como gastada.
3. Espera a la hora de reinicio. No cambies de modelo, de esfuerzo ni de cuenta (§10).
4. Si la entrega no puede esperar, §10: subagente limpio y aprobación explícita de Jesús. Nunca es una firma.
