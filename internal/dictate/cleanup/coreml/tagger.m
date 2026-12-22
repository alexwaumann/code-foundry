#import <CoreML/CoreML.h>
#import <Foundation/Foundation.h>

#include "tagger.h"

static bool fail(char **error, NSString *message) {
	*error = strdup(message.UTF8String ?: "unknown error");
	return false;
}

static bool failWith(char **error, NSError *cause) {
	return fail(error, cause.localizedDescription ?: @"unknown error");
}

bool cf_tagger_compile(const char *package, const char *compiled, char **error) {
	@autoreleasepool {
		NSURL *source = [NSURL fileURLWithPath:@(package)];
		NSURL *target = [NSURL fileURLWithPath:@(compiled) isDirectory:YES];
		dispatch_semaphore_t done = dispatch_semaphore_create(0);
		__block NSURL *temporary = nil;
		__block NSError *cause = nil;
		[MLModel compileModelAtURL:source
		         completionHandler:^(NSURL *url, NSError *err) {
			temporary = url;
			cause = err;
			dispatch_semaphore_signal(done);
		}];
		dispatch_semaphore_wait(done, DISPATCH_TIME_FOREVER);
		if (!temporary) return failWith(error, cause);
		NSError *err = nil;
		if (![NSFileManager.defaultManager moveItemAtURL:temporary toURL:target error:&err]) {
			[NSFileManager.defaultManager removeItemAtURL:temporary error:nil];
			return failWith(error, err);
		}
		return true;
	}
}

void *cf_tagger_load(const char *compiled, char **error) {
	@autoreleasepool {
		MLModelConfiguration *configuration = [MLModelConfiguration new];
		// Not a preference: on the GPU and the Neural Engine this model's INT8 weights give
		// wrong answers (Hex measured 44% agreement with its fixtures, 100% on the CPU).
		configuration.computeUnits = MLComputeUnitsCPUOnly;
		NSError *err = nil;
		MLModel *model = [MLModel modelWithContentsOfURL:[NSURL fileURLWithPath:@(compiled) isDirectory:YES]
		                                   configuration:configuration
		                                           error:&err];
		if (!model) {
			failWith(error, err);
			return NULL;
		}
		return (void *)CFBridgingRetain(model);
	}
}

static MLMultiArray *row(const int32_t *ids, int n, NSError **err) {
	MLMultiArray *a = [[MLMultiArray alloc] initWithShape:@[ @1, @(n) ] dataType:MLMultiArrayDataTypeInt32 error:err];
	[a getMutableBytesWithHandler:^(void *bytes, NSInteger size, NSArray<NSNumber *> *strides) {
		NSInteger step = strides[1].integerValue;
		for (int i = 0; i < n; i++) ((int32_t *)bytes)[i * step] = ids ? ids[i] : 1;
	}];
	return a;
}

// Copies a [1, n, width] output, whatever its strides, row by row.
static bool copyHead(MLMultiArray *head, int n, int width, float *out) {
	if (head.shape.count != 3 || head.shape[0].intValue != 1 || head.shape[1].intValue != n || head.shape[2].intValue != width)
		return false;
	NSInteger rowStep = head.strides[1].integerValue, step = head.strides[2].integerValue;
	MLMultiArrayDataType type = head.dataType;
	if (type != MLMultiArrayDataTypeFloat32) {
		for (int i = 0; i < n; i++)
			for (int j = 0; j < width; j++) out[i * width + j] = head[@[ @0, @(i), @(j) ]].floatValue;
		return true;
	}
	[head getBytesWithHandler:^(const void *bytes, NSInteger size) {
		const float *in = bytes;
		for (int i = 0; i < n; i++)
			for (int j = 0; j < width; j++) out[i * width + j] = in[i * rowStep + j * step];
	}];
	return true;
}

bool cf_tagger_run(void *tagger, const int32_t *ids, int n, float *const heads[5], const int widths[5], char **error) {
	@autoreleasepool {
		static NSString *const names[5] = {
			@"action_logits", @"left_punct_proj", @"right_punct_proj", @"case_logits", @"span_logits"
		};
		MLModel *model = (__bridge MLModel *)tagger;
		NSError *err = nil;
		MLMultiArray *tokens = row(ids, n, &err), *mask = tokens ? row(NULL, n, &err) : nil;
		if (!mask) return failWith(error, err);
		MLDictionaryFeatureProvider *input = [[MLDictionaryFeatureProvider alloc]
		    initWithDictionary:@{@"input_ids" : tokens, @"attention_mask" : mask}
		                 error:&err];
		id<MLFeatureProvider> output = input ? [model predictionFromFeatures:input error:&err] : nil;
		if (!output) return failWith(error, err);
		for (int i = 0; i < 5; i++) {
			MLMultiArray *head = [output featureValueForName:names[i]].multiArrayValue;
			if (!head || !copyHead(head, n, widths[i], heads[i]))
				return fail(error, [NSString stringWithFormat:@"the output %@ has the wrong shape", names[i]]);
		}
		return true;
	}
}

void cf_tagger_release(void *tagger) {
	@autoreleasepool {
		if (tagger) CFRelease(tagger);
	}
}
