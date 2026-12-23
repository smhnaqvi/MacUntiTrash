#import "Preflight.h"

#import <AppKit/AppKit.h>
#import <CommonCrypto/CommonDigest.h>
#import <Security/CMSDecoder.h>
#import <Security/Security.h>

NSString *const ProbeBundleID = @"com.deviatech.spaceglance";
static NSString *const StoredAccessGroupKey = @"firebase_auth_stored_user_access_group";

NSString *StringValue(id value) {
    return [value isKindOfClass:NSString.class] && [value length] > 0 ? value : nil;
}

static NSDictionary *DictionaryValue(id value) {
    return [value isKindOfClass:NSDictionary.class] ? value : nil;
}

static NSArray *ArrayValue(id value) {
    return [value isKindOfClass:NSArray.class] ? value : nil;
}

NSString *NewFirebaseProbeAppName(BOOL google) {
    NSString *suffix = [NSUUID.UUID.UUIDString stringByReplacingOccurrencesOfString:@"-" withString:@""];
    return [NSString stringWithFormat:@"SpaceGlanceNativeProbe%@%@", google ? @"Google" : @"Apple", suffix];
}

static NSString *FirebasePreferencesDomain(NSString *googleAppID) {
    return [@"com.google.Firebase.Auth.firebase_auth_" stringByAppendingString:googleAppID];
}

static BOOL HasStoredAccessGroup(NSDictionary *preferences) {
    return preferences[StoredAccessGroupKey] != nil;
}

static BOOL IsSupportedChrome(NSString *identifier, NSDictionary *capabilities) {
    return [identifier isEqualToString:@"com.google.Chrome"] && [capabilities[@"IsSupported"] isEqual:@YES];
}

BOOL CanUseChromeForGoogleSignIn(void) {
    // Inspect the registered handler without opening it or reading browser profile data.
    NSURL *handler = [NSWorkspace.sharedWorkspace URLForApplicationToOpenURL:
                      [NSURL URLWithString:@"https://accounts.google.com/"]];
    NSBundle *browser = handler ? [NSBundle bundleWithURL:handler] : nil;
    return IsSupportedChrome(browser.bundleIdentifier,
        DictionaryValue(browser.infoDictionary[@"ASWebAuthenticationSessionWebBrowserSupportCapabilities"]));
}

static NSDictionary *ReadPlist(NSData *data) {
    if (!data) return nil;
    return DictionaryValue([NSPropertyListSerialization propertyListWithData:data
                                                                      options:NSPropertyListImmutable
                                                                       format:NULL error:NULL]);
}

static NSString *CertificateName(SecCertificateRef certificate) {
    CFStringRef name = NULL;
    if (SecCertificateCopyCommonName(certificate, &name) != errSecSuccess) return nil;
    return CFBridgingRelease(name);
}

static NSString *CheckConfig(NSDictionary *config, NSDictionary *info, BOOL google) {
    if (!config) return @"firebase_config_invalid";
    if (![StringValue(config[@"PROJECT_ID"]) isEqualToString:@"spaceglance"] ||
        ![StringValue(config[@"BUNDLE_ID"]) isEqualToString:ProbeBundleID]) {
        return @"firebase_project_or_bundle_mismatch";
    }
    if (!StringValue(config[@"GOOGLE_APP_ID"]) || !StringValue(config[@"API_KEY"])) {
        return @"firebase_client_fields_missing";
    }
    if (!google) return nil;

    NSString *client = StringValue(config[@"CLIENT_ID"]);
    NSString *scheme = StringValue(config[@"REVERSED_CLIENT_ID"]);
    NSArray *labels = [client componentsSeparatedByString:@"."];
    NSString *reversed = [[[labels reverseObjectEnumerator] allObjects] componentsJoinedByString:@"."];
    if (labels.count != 4 || ![client hasSuffix:@".apps.googleusercontent.com"] ||
        ![scheme isEqualToString:reversed] ||
        [scheme rangeOfString:@"^com\\.googleusercontent\\.apps\\.[A-Za-z0-9-]+$"
                      options:NSRegularExpressionSearch].location == NSNotFound) {
        return @"google_client_fields_invalid";
    }
    NSString *declaredClient = StringValue(info[@"GIDClientID"]);
    if (info[@"GIDClientID"] && ![declaredClient isEqualToString:client]) {
        return @"google_client_mismatch";
    }
    for (id urlType in ArrayValue(info[@"CFBundleURLTypes"])) {
        if ([ArrayValue(DictionaryValue(urlType)[@"CFBundleURLSchemes"]) containsObject:scheme]) {
            return nil;
        }
    }
    return @"google_callback_scheme_missing";
}

static NSDictionary *SigningInformation(NSBundle *bundle) {
    const SecCSFlags offline = kSecCSNoNetworkAccess;
    SecStaticCodeRef codeRef = NULL;
    if (SecStaticCodeCreateWithPath((__bridge CFURLRef)bundle.bundleURL, offline, &codeRef) != errSecSuccess) {
        return nil;
    }
    id code = CFBridgingRelease(codeRef);
    SecRequirementRef requirementRef = NULL;
    NSString *requirementText = @"anchor apple generic and identifier \"com.deviatech.spaceglance\" "
                                @"and certificate 1[field.1.2.840.113635.100.6.2.1] exists";
    if (SecRequirementCreateWithString((__bridge CFStringRef)requirementText,
                                       kSecCSDefaultFlags, &requirementRef) != errSecSuccess) {
        return nil;
    }
    id requirement = CFBridgingRelease(requirementRef);
    if (SecStaticCodeCheckValidity((__bridge SecStaticCodeRef)code,
                                   offline | kSecCSStrictValidate | kSecCSCheckNestedCode,
                                   (__bridge SecRequirementRef)requirement) != errSecSuccess) {
        return nil;
    }
    CFDictionaryRef info = NULL;
    if (SecCodeCopySigningInformation((__bridge SecCodeRef)code, kSecCSSigningInformation, &info) != errSecSuccess) {
        return nil;
    }
    NSDictionary *signedInfo = CFBridgingRelease(info);
    NSArray *certificates = ArrayValue(signedInfo[(__bridge NSString *)kSecCodeInfoCertificates]);
    if (!certificates.count ||
        ![CertificateName((__bridge SecCertificateRef)certificates.firstObject) hasPrefix:@"Apple Development: "]) {
        return nil;
    }
    return signedInfo;
}

static NSString *CertificateSHA256(SecCertificateRef certificate) {
    NSData *der = CFBridgingRelease(SecCertificateCopyData(certificate));
    if (!der) return nil;
    unsigned char digest[CC_SHA256_DIGEST_LENGTH];
    CC_SHA256(der.bytes, (CC_LONG)der.length, digest);
    NSMutableString *result = [NSMutableString stringWithCapacity:2 * sizeof(digest)];
    for (NSUInteger index = 0; index < sizeof(digest); index++) {
        [result appendFormat:@"%02x", digest[index]];
    }
    return result;
}

static BOOL IsAppleProfileSigner(SecTrustRef trust) {
    if (SecTrustSetNetworkFetchAllowed(trust, false) != errSecSuccess ||
        !SecTrustEvaluateWithError(trust, NULL)) {
        return NO;
    }
    NSArray *chain = CFBridgingRelease(SecTrustCopyCertificateChain(trust));
    if (chain.count < 2) return NO;

    NSString *commonName = CertificateName((__bridge SecCertificateRef)chain.firstObject);
    if (![commonName isEqualToString:@"Mac OS X Provisioning Profile Signing"]) return NO;

    // Public trust anchors from https://www.apple.com/certificateauthority/.
    NSString *root = CertificateSHA256((__bridge SecCertificateRef)chain.lastObject);
    return [root isEqualToString:@"b0b1730ecbc7ff4505142c49f1295e6eda6bcaed7e2c68c5be91b5a11001f024"] ||
           [root isEqualToString:@"c2b9b042dd57830e7d117dac55ac8ae19407d38e41d88f3215bc3a890444a050"] ||
           [root isEqualToString:@"63343abfb89a6a03ebb57e9b3f5fa7be7c4f5c756f3017b3a8c488c3653e9179"];
}

static NSDictionary *ReadProfile(NSData *cms) {
    if (!cms.length) return nil;
    CMSDecoderRef decoderRef = NULL;
    if (CMSDecoderCreate(&decoderRef) != errSecSuccess) return nil;
    id decoder = CFBridgingRelease(decoderRef);
    if (CMSDecoderUpdateMessage((__bridge CMSDecoderRef)decoder, cms.bytes, cms.length) != errSecSuccess ||
        CMSDecoderFinalizeMessage((__bridge CMSDecoderRef)decoder) != errSecSuccess) {
        return nil;
    }
    id policy = CFBridgingRelease(SecPolicyCreateBasicX509());
    if (!policy) return nil;
    CMSSignerStatus state;
    SecTrustRef trustRef = NULL;
    OSStatus status = CMSDecoderCopySignerStatus((__bridge CMSDecoderRef)decoder, 0,
                                               (__bridge CFTypeRef)policy, false, &state, &trustRef, NULL);
    id trust = CFBridgingRelease(trustRef);
    if (status != errSecSuccess || state != kCMSSignerValid || !trust ||
        !IsAppleProfileSigner((__bridge SecTrustRef)trust)) {
        return nil;
    }
    CFDataRef payload = NULL;
    if (CMSDecoderCopyContent((__bridge CMSDecoderRef)decoder, &payload) != errSecSuccess) return nil;
    return ReadPlist(CFBridgingRelease(payload));
}

static BOOL ProfileAllowsGroup(NSArray *groups, NSString *group) {
    for (id value in groups) {
        NSString *entry = StringValue(value);
        if ([entry isEqualToString:group] ||
            ([entry hasSuffix:@".*"] && [group hasPrefix:[entry substringToIndex:entry.length - 1]])) {
            return YES;
        }
    }
    return NO;
}

static NSString *AppIdentifier(NSDictionary *entitlements) {
    return StringValue(entitlements[@"com.apple.application-identifier"]) ?:
           StringValue(entitlements[@"application-identifier"]);
}

static BOOL AllowsDebugging(NSDictionary *entitlements) {
    return [(entitlements[@"com.apple.security.get-task-allow"] ?:
             entitlements[@"get-task-allow"]) isEqual:@YES];
}

static NSString *CheckProfile(NSDictionary *profile, NSDictionary *signedInfo, BOOL google) {
    if (!profile) return @"development_profile_untrusted";
    NSDate *expiration = profile[@"ExpirationDate"];
    if (![expiration isKindOfClass:NSDate.class] || [expiration timeIntervalSinceNow] <= 0) {
        return @"development_profile_expired";
    }
    NSDictionary *profileEntitlements = DictionaryValue(profile[@"Entitlements"]);
    NSDictionary *signedEntitlements = DictionaryValue(signedInfo[(__bridge NSString *)kSecCodeInfoEntitlementsDict]);
    NSString *team = StringValue(signedInfo[(__bridge NSString *)kSecCodeInfoTeamIdentifier]);
    NSString *application = team ? [NSString stringWithFormat:@"%@.%@", team, ProbeBundleID] : nil;
    if (!team || ![ArrayValue(profile[@"TeamIdentifier"]) containsObject:team] ||
        ![AppIdentifier(signedEntitlements) isEqualToString:application] ||
        ![AppIdentifier(profileEntitlements) isEqualToString:application]) {
        return @"development_profile_app_or_team_mismatch";
    }
    if (!AllowsDebugging(profileEntitlements) || !AllowsDebugging(signedEntitlements) ||
        !ArrayValue(profile[@"ProvisionedDevices"]).count) {
        return @"development_profile_required";
    }
    NSArray *certificates = ArrayValue(signedInfo[(__bridge NSString *)kSecCodeInfoCertificates]);
    NSData *leaf = certificates.count ? CFBridgingRelease(
        SecCertificateCopyData((__bridge SecCertificateRef)certificates.firstObject)) : nil;
    if (!leaf || ![ArrayValue(profile[@"DeveloperCertificates"]) containsObject:leaf]) {
        return @"development_profile_certificate_mismatch";
    }
    if (![ArrayValue(signedEntitlements[@"keychain-access-groups"]) containsObject:application] ||
        !ProfileAllowsGroup(ArrayValue(profileEntitlements[@"keychain-access-groups"]), application)) {
        return @"keychain_group_not_provisioned";
    }
    if (!google &&
        (![ArrayValue(profileEntitlements[@"com.apple.developer.applesignin"]) containsObject:@"Default"] ||
         ![ArrayValue(signedEntitlements[@"com.apple.developer.applesignin"]) containsObject:@"Default"])) {
        return @"apple_sign_in_entitlement_missing";
    }
    if ([signedEntitlements[@"com.apple.security.app-sandbox"] isEqual:@YES] &&
        ![signedEntitlements[@"com.apple.security.network.client"] isEqual:@YES]) {
        return @"sandbox_network_client_missing";
    }
    return nil;
}

NSString *CheckPreflight(NSBundle *bundle, BOOL google) {
    if (![bundle.bundleIdentifier isEqualToString:ProbeBundleID]) return @"wrong_bundle_identifier";
    NSURL *config = [bundle URLForResource:@"GoogleService-Info" withExtension:@"plist"];
    if (!config) return @"firebase_config_missing";
    NSURL *profile = [bundle.bundleURL URLByAppendingPathComponent:@"Contents/embedded.provisionprofile"];
    if (![profile checkResourceIsReachableAndReturnError:NULL]) return @"development_profile_missing";
    NSDictionary *signedInfo = SigningInformation(bundle);
    if (!signedInfo) return @"development_signature_required";
    NSString *profileError = CheckProfile(ReadProfile([NSData dataWithContentsOfURL:profile]), signedInfo, google);
    if (profileError) return profileError;
    NSDictionary *options = ReadPlist([NSData dataWithContentsOfURL:config]);
    NSString *configError = CheckConfig(options, bundle.infoDictionary, google);
    if (configError) return configError;

    // Firebase 13.3.0 looks up this preference by Google app ID, even for a named app.
    // Inspect its presence only, before Firebase can load a shared Keychain session.
    NSString *domain = FirebasePreferencesDomain(options[@"GOOGLE_APP_ID"]);
    if (HasStoredAccessGroup([NSUserDefaults.standardUserDefaults persistentDomainForName:domain])) {
        return @"firebase_shared_session_configured";
    }
    if (google && !CanUseChromeForGoogleSignIn()) return @"chrome_default_auth_handler_required";
    return nil;
}

BOOL RunPreflightSelfTests(void) {
    NSDictionary *fixture = @{
        @"PROJECT_ID": @"spaceglance", @"BUNDLE_ID": ProbeBundleID,
        @"GOOGLE_APP_ID": @"fixture", @"API_KEY": @"fixture",
        @"CLIENT_ID": @"fixture.apps.googleusercontent.com",
        @"REVERSED_CLIENT_ID": @"com.googleusercontent.apps.fixture",
    };
    NSDictionary *info = @{
        @"CFBundleURLTypes": @[@{@"CFBundleURLSchemes": @[@"com.googleusercontent.apps.fixture"]}],
    };
    NSMutableDictionary *wrongProject = [fixture mutableCopy];
    wrongProject[@"PROJECT_ID"] = @"fixture";
    NSMutableDictionary *wrongScheme = [fixture mutableCopy];
    wrongScheme[@"REVERSED_CLIENT_ID"] = @"com.googleusercontent.apps.other";
    NSDictionary *expired = @{@"ExpirationDate": [NSDate dateWithTimeIntervalSinceNow:-60]};
    NSString *googleApp = NewFirebaseProbeAppName(YES);
    NSString *appleApp = NewFirebaseProbeAppName(NO);
    return CheckConfig(fixture, info, YES) == nil &&
           CheckConfig(fixture, @{}, NO) == nil &&
           [CheckConfig(wrongProject, info, YES) isEqualToString:@"firebase_project_or_bundle_mismatch"] &&
           [CheckConfig(wrongScheme, info, YES) isEqualToString:@"google_client_fields_invalid"] &&
           [CheckConfig(fixture, @{}, YES) isEqualToString:@"google_callback_scheme_missing"] &&
           ReadProfile([@"fixture" dataUsingEncoding:NSUTF8StringEncoding]) == nil &&
           [CheckProfile(expired, @{}, YES) isEqualToString:@"development_profile_expired"] &&
           ProfileAllowsGroup(@[@"TEST.*"], @"TEST.example") &&
           !ProfileAllowsGroup(@[@"TEST.*"], @"OTHER.example") &&
           [FirebasePreferencesDomain(@"fixture") isEqualToString:@"com.google.Firebase.Auth.firebase_auth_fixture"] &&
           HasStoredAccessGroup(@{StoredAccessGroupKey: [NSData data]}) &&
           !HasStoredAccessGroup(@{}) &&
           IsSupportedChrome(@"com.google.Chrome", @{@"IsSupported": @YES}) &&
           !IsSupportedChrome(@"com.google.Chrome", @{}) &&
           !IsSupportedChrome(@"fixture.other-browser", @{@"IsSupported": @YES}) &&
           [googleApp hasPrefix:@"SpaceGlanceNativeProbeGoogle"] &&
           [appleApp hasPrefix:@"SpaceGlanceNativeProbeApple"] &&
           ![googleApp isEqualToString:NewFirebaseProbeAppName(YES)] &&
           ![appleApp isEqualToString:NewFirebaseProbeAppName(NO)];
}
