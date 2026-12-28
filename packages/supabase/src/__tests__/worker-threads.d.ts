/** Lo que usa `pestana-congelada.test.ts`. El paquete es del navegador: no se le cargan los tipos de Node enteros. */
declare module 'node:worker_threads' {
  export class Worker {
    constructor(url: URL, options: { workerData: unknown })
    on(event: 'error', listener: (error: Error) => void): this
    on(
      event: 'message',
      listener: (m: {
        lista?: true
        id: number
        respuesta?: unknown
        fallo?: string
        candado: number
        nombre: string
        pide?: 'tomar' | 'soltar'
        steal?: boolean
        ifAvailable?: boolean
      }) => void,
    ): this
    postMessage(message: unknown): void
    terminate(): Promise<number>
  }
}
