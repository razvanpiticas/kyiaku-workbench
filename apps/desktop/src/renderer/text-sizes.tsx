import { TEXT_SIZES, type TextSize } from "@workbench/contracts"
import { Check } from "lucide-react"
import { useRef, type KeyboardEvent } from "react"

const NAME: Readonly<Record<TextSize, string>> = { smallest: "Smallest", smaller: "Smaller", standard: "Standard", larger: "Larger", largest: "Largest" }

interface TextSizesProps {
  readonly current: TextSize
  readonly choose: (size: TextSize) => void
}

/** The five sizes of the terminal text as one choice. The arrow keys move between them, Home and End go to the ends, and the current one is marked. */
export function TextSizes({ current, choose }: TextSizesProps) {
  const group = useRef<HTMLDivElement>(null)
  const move = (event: KeyboardEvent, index: number) => {
    const step = event.key === "ArrowDown" || event.key === "ArrowRight" ? 1 : event.key === "ArrowUp" || event.key === "ArrowLeft" ? -1 : 0
    const next = event.key === "Home" ? 0 : event.key === "End" ? TEXT_SIZES.length - 1 : step === 0 ? undefined : Math.min(TEXT_SIZES.length - 1, Math.max(0, index + step))
    const size = next === undefined ? undefined : TEXT_SIZES[next]
    if (size === undefined) return
    event.preventDefault()
    group.current?.querySelectorAll<HTMLButtonElement>("button")[next ?? 0]?.focus()
    choose(size)
  }
  return <div role="radiogroup" aria-labelledby="text-size-heading" className="sizes" ref={group}>
    <p id="text-size-heading" className="heading">Text size</p>
    {TEXT_SIZES.map((size, index) => <button
      key={size} type="button" role="radio" aria-checked={size === current} aria-label={`${NAME[size]} terminal text`}
      tabIndex={size === current ? 0 : -1} onKeyDown={event => move(event, index)} onClick={() => choose(size)}
    >
      <span aria-hidden="true">{NAME[size]}</span>{size === current && <Check aria-hidden="true" />}
    </button>)}
  </div>
}
