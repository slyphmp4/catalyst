import { useLocation, useOutlet } from "react-router-dom"
import { AnimatePresence, motion, useReducedMotion } from "motion/react"

export function AnimatedOutlet() {
    const outlet = useOutlet()
    const location = useLocation()
    const reducedMotion = useReducedMotion()
    const detail = location.pathname.startsWith("/servers/")
    if (reducedMotion) return <div className="flex min-h-full flex-col overflow-hidden">{outlet}</div>

    return (
        <div className="flex min-h-full flex-col overflow-hidden">
            <AnimatePresence mode="wait" initial={false}>
                <motion.div
                    key={location.pathname}
                    className="flex min-h-full flex-col"
                    initial={{ opacity: 0, y: 8 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: -4, transition: { duration: detail ? 0.06 : 0.12, ease: "easeOut" } }}
                    transition={{ duration: detail ? 0.14 : 0.18, ease: "easeOut" }}
                >
                    {outlet}
                </motion.div>
            </AnimatePresence>
        </div>
    )
}
