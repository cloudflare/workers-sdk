import * as React from "react";

interface SplitPaneProps {
	children: [React.ReactNode, React.ReactNode];
	defaultSize?: number;
	minSize?: number;
	primary?: "first" | "second";
	resizerClassName?: string;
	split?: "horizontal" | "vertical";
}

export function SplitPane({
	children,
	defaultSize = 200,
	minSize = 100,
	primary = "first",
	resizerClassName = "",
	split = "vertical",
}: SplitPaneProps): React.JSX.Element {
	const isHorizontal = split === "horizontal";
	const containerRef = React.useRef<HTMLDivElement>(null);
	const dragStateRef = React.useRef<{
		startPos: number;
		startSize: number;
		containerSize: number;
	} | null>(null);

	const [size, setSize] = React.useState<number>(defaultSize);
	const [isDragging, setIsDragging] = React.useState<boolean>(false);

	const onPointerDown = React.useCallback(
		(e: React.PointerEvent<HTMLDivElement>) => {
			const container = containerRef.current;
			if (!container) {
				return;
			}

			e.currentTarget.setPointerCapture(e.pointerId);
			dragStateRef.current = {
				startPos: isHorizontal ? e.clientY : e.clientX,
				startSize: size,
				containerSize: isHorizontal
					? container.clientHeight
					: container.clientWidth,
			};
			setIsDragging(true);
		},
		[isHorizontal, size]
	);

	const onPointerMove = React.useCallback(
		(e: React.PointerEvent<HTMLDivElement>) => {
			const drag = dragStateRef.current;
			if (!drag) {
				return;
			}

			const currentPos = isHorizontal ? e.clientY : e.clientX;
			const delta = currentPos - drag.startPos;
			const rawSize =
				primary === "second" ? drag.startSize - delta : drag.startSize + delta;

			const maxSize = Math.max(minSize, drag.containerSize - minSize);
			setSize(Math.min(Math.max(rawSize, minSize), maxSize));
		},
		[isHorizontal, minSize, primary]
	);

	const onPointerUp = React.useCallback(
		(e: React.PointerEvent<HTMLDivElement>) => {
			if (dragStateRef.current) {
				e.currentTarget.releasePointerCapture(e.pointerId);
				dragStateRef.current = null;
				setIsDragging(false);
			}
		},
		[]
	);

	const [firstChild, secondChild] = React.Children.toArray(children);
	const sizeProp = isHorizontal ? "height" : "width";

	return (
		<div
			ref={containerRef}
			className={`flex h-full w-full overflow-hidden ${isHorizontal ? "flex-col" : "flex-row"} ${isDragging ? "select-none" : ""}`}
		>
			<div
				style={primary === "first" ? { [sizeProp]: `${size}px` } : undefined}
				className={
					primary === "first"
						? "shrink-0 overflow-hidden"
						: "min-h-0 min-w-0 flex-1 overflow-hidden"
				}
			>
				<div className="flex h-full w-full"> {firstChild} </div>
			</div>
			<div
				role="separator"
				aria-orientation={isHorizontal ? "horizontal" : "vertical"}
				onPointerDown={onPointerDown}
				onPointerMove={onPointerMove}
				onPointerUp={onPointerUp}
				onPointerCancel={onPointerUp}
				style={{ backgroundClip: "padding-box" }}
				className={`z-10 shrink-0 ${isHorizontal
						? "-my-1.25 h-2.75 min-h-2.75 cursor-row-resize border-y-[5px] border-transparent"
						: "-mx-1.25 w-2.75 min-w-2.75 cursor-col-resize border-x-[5px] border-transparent"
					} ${resizerClassName}`}
			/>
			<div
				style={primary === "second" ? { [sizeProp]: `${size}px` } : undefined}
				className={
					primary === "second"
						? "shrink-0 overflow-hidden"
						: "min-h-0 min-w-0 flex-1 overflow-hidden"
				}
			>
				<div className="flex h-full w-full"> {secondChild} </div>
			</div>
		</div>
	);
}
