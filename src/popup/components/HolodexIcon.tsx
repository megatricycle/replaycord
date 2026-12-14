import type { IconType } from 'react-icons';

const HOLODEX_PINK = '#f06292';
const HOLODEX_BLUE = '#64b5f6';

export const HolodexIcon: IconType = ({ size = '1em', ...props }) => (
    <svg
        {...props}
        width={size}
        height={size}
        viewBox="0 0 49.531 46.719"
        xmlns="http://www.w3.org/2000/svg"
    >
        <g transform="translate(-71.24 -130.01)">
            <path
                d="m118.65 149.7a4.2333 4.2333 0 0 1 0 7.3324l-33.127 19.126a4.2333 4.2333 0 0 1-6.35-3.6662v-38.252a4.2333 4.2333 0 0 1 6.35-3.6662"
                fill={HOLODEX_PINK}
            />
            <path
                d="m110.72 149.68a4.2333 4.2333 0 0 1 0 7.3324l-33.127 19.126a4.2333 4.2333 0 0 1-6.35-3.6662v-38.252a4.2333 4.2333 0 0 1 6.35-3.6662"
                fill={HOLODEX_BLUE}
            />
        </g>
    </svg>
);
