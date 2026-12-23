#import <Foundation/Foundation.h>

extern NSString *const ProbeBundleID;
NSString *StringValue(id value);
NSString *NewFirebaseProbeAppName(BOOL google);
BOOL CanUseChromeForGoogleSignIn(void);
NSString *CheckPreflight(NSBundle *bundle, BOOL google);
BOOL RunPreflightSelfTests(void);
