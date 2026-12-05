export declare const EXEMPT_LABEL: 'no-demo';
export declare function isDocs(path: string): boolean;
export declare function hasImage(body: string | null | undefined): boolean;
export declare function evaluate(pr: {body?: string | null; labels?: string[]; files?: {path: string; status?: string}[]}): {pass: boolean; reason: string};
