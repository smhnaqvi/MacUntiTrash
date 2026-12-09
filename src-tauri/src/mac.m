#import <AppKit/AppKit.h>

// Return -1 on lookup failure so callers can fail closed.
int sg_package(const char *path) {
    @autoreleasepool {
        NSURL *url = [NSURL fileURLWithPath:@(path)];
        NSNumber *package = nil;
        if (![url getResourceValue:&package forKey:NSURLIsPackageKey error:nil]) return -1;
        return package.boolValue;
    }
}

int sg_running(const char *identifier) {
    @autoreleasepool {
        return [NSRunningApplication runningApplicationsWithBundleIdentifier:@(identifier)].count > 0;
    }
}
