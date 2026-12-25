#import <AppKit/AppKit.h>
#import <Security/SecTask.h>

static NSString *const diskKey = @"SpaceGlanceStartupDiskBookmark";

bool sg_sandboxed(void) {
    SecTaskRef task = SecTaskCreateFromSelf(NULL);
    if (!task) return true;
    CFErrorRef error = NULL;
    NSNumber *value = CFBridgingRelease(SecTaskCopyValueForEntitlement(
        task, CFSTR("com.apple.security.app-sandbox"), &error));
    CFRelease(task);
    if (error) {
        CFRelease(error);
        return true;
    }
    return value.boolValue;
}

static BOOL startupRoot(NSURL *url) {
    return url.isFileURL && [url.URLByResolvingSymlinksInPath.path isEqualToString:@"/"];
}

static NSData *diskBookmark(NSURL *url) {
    return [url bookmarkDataWithOptions:NSURLBookmarkCreationWithSecurityScope |
                                       NSURLBookmarkCreationSecurityScopeAllowOnlyReadAccess
        includingResourceValuesForKeys:nil relativeToURL:nil error:nil];
}

static NSURL *openDiskBookmark(NSData *data) {
    if (!data.length) return nil;
    BOOL stale = NO;
    NSURL *url = [NSURL URLByResolvingBookmarkData:data
        options:NSURLBookmarkResolutionWithSecurityScope | NSURLBookmarkResolutionWithoutUI |
                NSURLBookmarkResolutionWithoutMounting
        relativeToURL:nil bookmarkDataIsStale:&stale error:nil];
    if (![url startAccessingSecurityScopedResource]) return nil;
    if (!startupRoot(url)) {
        [url stopAccessingSecurityScopedResource];
        return nil;
    }
    if (stale) {
        NSData *renewed = diskBookmark(url);
        if (renewed) [NSUserDefaults.standardUserDefaults setObject:renewed forKey:diskKey];
    }
    return url;
}

// Called from the blocking scan worker. Only the panel runs on the AppKit thread.
// Return 0 on cancellation, -1 for a wrong selection and -2 on bookmark failure.
int sg_acquire_disk(void **scope) {
    @autoreleasepool {
        NSUserDefaults *defaults = NSUserDefaults.standardUserDefaults;
        NSURL *url = openDiskBookmark([defaults dataForKey:diskKey]);
        if (!url) {
            __block NSURL *picked = nil;
            dispatch_sync(dispatch_get_main_queue(), ^{
                NSOpenPanel *panel = [NSOpenPanel openPanel];
                panel.canChooseFiles = NO;
                panel.canChooseDirectories = YES;
                panel.allowsMultipleSelection = NO;
                panel.canCreateDirectories = NO;
                panel.directoryURL = [NSURL fileURLWithPath:@"/" isDirectory:YES];
                panel.prompt = @"Allow";
                panel.message = @"Choose the startup disk itself to scan it. SpaceGlance remembers read-only access on this Mac.";
                if ([panel runModal] == NSModalResponseOK) picked = panel.URL;
            });
            if (!picked) return 0;
            BOOL valid = startupRoot(picked);
            NSData *data = valid ? diskBookmark(picked) : nil;
            // Drop the panel's implicit grant before using the read-only bookmark.
            [picked stopAccessingSecurityScopedResource];
            if (!valid) return -1;
            url = openDiskBookmark(data);
            if (!url) return -2;
            [defaults setObject:data forKey:diskKey];
        }
        *scope = (__bridge_retained void *)url;
        return 1;
    }
}

void sg_release_disk(void *scope) {
    @autoreleasepool {
        NSURL *url = CFBridgingRelease(scope);
        [url stopAccessingSecurityScopedResource];
    }
}

bool sg_startup_name(char *out, size_t capacity) {
    @autoreleasepool {
        NSURL *root = [NSURL fileURLWithPath:@"/" isDirectory:YES];
        NSString *name = nil;
        return [root getResourceValue:&name forKey:NSURLVolumeLocalizedNameKey error:nil]
            && name.length && [name getCString:out maxLength:capacity encoding:NSUTF8StringEncoding];
    }
}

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

void sg_show_about(void) {
    NSBundle *bundle = NSBundle.mainBundle;
    NSMutableParagraphStyle *style = [NSMutableParagraphStyle new];
    style.alignment = NSTextAlignmentCenter;
    NSMutableAttributedString *credits = [[NSMutableAttributedString alloc]
        initWithString:@"Developed by Deviatech\ndeviatech.com"
        attributes:@{NSParagraphStyleAttributeName: style,
                     NSFontAttributeName: [NSFont systemFontOfSize:NSFont.smallSystemFontSize]}];
    [credits addAttribute:NSLinkAttributeName value:[NSURL URLWithString:@"https://deviatech.com/"]
                    range:[credits.string rangeOfString:@"deviatech.com"]];
    [NSApp orderFrontStandardAboutPanelWithOptions:@{
        NSAboutPanelOptionApplicationName: @"SpaceGlance",
        NSAboutPanelOptionApplicationIcon: NSApp.applicationIconImage,
        NSAboutPanelOptionApplicationVersion: [bundle objectForInfoDictionaryKey:@"CFBundleShortVersionString"] ?: @"",
        NSAboutPanelOptionVersion: [bundle objectForInfoDictionaryKey:@"CFBundleVersion"] ?: @"",
        NSAboutPanelOptionCredits: credits
    }];
}

// Only the selected bundle reaches this helper. Return a bounded PNG thumbnail.
bool sg_app_icon(const char *path, char *out, size_t capacity) {
    @autoreleasepool {
        NSImage *icon = [NSWorkspace.sharedWorkspace iconForFile:@(path)];
        NSRect rect = NSMakeRect(0, 0, 80, 80);
        CGImageRef image = [icon CGImageForProposedRect:&rect context:nil hints:nil];
        if (!image) return false;
        NSBitmapImageRep *bitmap = [[NSBitmapImageRep alloc] initWithBitmapDataPlanes:nil
            pixelsWide:80 pixelsHigh:80 bitsPerSample:8 samplesPerPixel:4 hasAlpha:YES
            isPlanar:NO colorSpaceName:NSDeviceRGBColorSpace bytesPerRow:0 bitsPerPixel:0];
        NSGraphicsContext *context = [NSGraphicsContext graphicsContextWithBitmapImageRep:bitmap];
        if (!context) return false;
        CGContextDrawImage(context.CGContext, rect, image);
        NSData *png = [bitmap representationUsingType:NSBitmapImageFileTypePNG properties:@{}];
        return [[png base64EncodedStringWithOptions:0] getCString:out maxLength:capacity encoding:NSASCIIStringEncoding];
    }
}

int sg_data_uuid(char *buffer, size_t capacity) {
    @autoreleasepool {
        NSURL *url = [NSURL fileURLWithPath:@"/System/Volumes/Data"];
        NSString *uuid = nil;
        return [url getResourceValue:&uuid forKey:NSURLVolumeUUIDStringKey error:nil]
            && [uuid getCString:buffer maxLength:capacity encoding:NSUTF8StringEncoding];
    }
}
