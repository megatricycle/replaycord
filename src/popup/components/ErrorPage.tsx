import { useEffect, useRef } from 'react';
import { FaRegMeh } from 'react-icons/fa';
import type { PopupErrorContext } from '../utils/errorReporting';
import { reportPopupError } from '../utils/errorReporting';
import { GenericMessagePage } from './GenericMessagePage';

type ErrorPageProps = {
    context: PopupErrorContext;
    /**
     * The failures that sent the popup here. `null`/`undefined` entries are
     * skipped. An empty list means the caller logs the failure itself, so the
     * page stays silent (used by the error boundary's component stack).
     */
    errors?: readonly unknown[];
};

export function ErrorPage({ context, errors = [] }: ErrorPageProps) {
    const logged = useRef(false);

    function logFailureOnce() {
        // The page re-renders while it is visible (query polling, parent
        // state), but the reason only has to reach the console once per visit.
        if (logged.current) {
            return;
        }

        const failures = errors.filter(
            (error) => error !== undefined && error !== null,
        );

        // An empty list means the caller reports the failure itself - the
        // error boundary has to log the component stack only it can see.
        if (!failures.length) {
            return;
        }

        logged.current = true;
        reportPopupError(context, ...failures);
    }

    useEffect(logFailureOnce, [context, errors]);

    return (
        <GenericMessagePage icon={FaRegMeh} showTitleBar={false}>
            <p>Something went wrong. Please refresh the page.</p>
        </GenericMessagePage>
    );
}
