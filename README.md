# Conquián Mexicano

Juego web de Conquián y simulador para estudiar el efecto de la memoria y la planificación.

## Jugar

Desde la raíz del repositorio, inicia un servidor local con Python 3.

```sh
python3 -m http.server 8000 --bind 127.0.0.1
```

Abre [el juego local](http://127.0.0.1:8000/).

## Experimentos

Clona o descarga el repositorio y abre los reportes HTML en tu navegador. Cada fase conserva sus datos en JSON y CSV.

| Fase | Reporte | Datos |
| --- | --- | --- |
| 1 · Estrategias y memoria | [Reporte](results/reporte.html) · [Auditoría](results/auditoria.html) | [Torneo](results/torneo.json) · [Memoria](results/memoria.json) |
| 2 · Corrección terminal, bifurcaciones y Oracle | [Reporte](results/fase2/reporte-fase2.html) | [Análisis](results/fase2/analisis.json) |
| 3 · Calidad de decisión y continuaciones | [Reporte](results/fase3/reporte-fase3.html) | [Análisis](results/fase3/analisis.json) · [Partidas de validación](results/fase3/validacion-partidas.csv) |

El simulador requiere Node.js 22 o posterior y funciona sin instalar dependencias.

```sh
node --test simulator/*.test.mjs
node simulator/phase3.mjs --replay oracle:4
```

La [guía del simulador](simulator/README.md) describe cómo reproducir los experimentos, reejecutar ejemplos y generar los reportes.
