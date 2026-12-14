/* istanbul ignore file */
/* tslint:disable */
/* eslint-disable */
export type ApiResult = {
	readonly url: string;
	readonly ok: boolean;
	readonly status: number;
	readonly statusText: string;
	readonly body: any;
	readonly errors?: Array<{ code: number; message: string }>;
};
