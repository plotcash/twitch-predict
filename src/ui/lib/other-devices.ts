/** What the profile says after "Sign out other devices": only sessions that were still valid count. */
export function closedMessage(closed:number):string{
 if(closed===0)return 'No other devices were signed in.';
 return closed===1?'Signed out 1 other device.':`Signed out ${closed} other devices.`;
}
