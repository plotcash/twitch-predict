/** On-chain package amounts and USDC prices in the mint's six-decimal base units. */
export const PLOT_PACKAGES={
 'plot-1000':{plot:'1000',usdc:'1000000'},
 'plot-3000':{plot:'3000',usdc:'3000000'},
 'plot-5000':{plot:'5000',usdc:'5000000'},
} as const;
export type NewPlotPackageId=keyof typeof PLOT_PACKAGES;
