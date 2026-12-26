import { Injectable } from '@angular/core';

@Injectable({
    providedIn: 'root'
})
export class TempDataService {
    private tempData: { [key: string]: any } = {};

    setData(key: string, data: any): void {
        this.tempData[key] = data;
    }

    getData(key: string): any {
        const data = this.tempData[key];
        // Clear data after retrieving for security
        delete this.tempData[key];
        return data;
    }

    peekData(key: string): any {
        // View data without clearing it
        return this.tempData[key];
    }

    clearData(key: string): void {
        delete this.tempData[key];
    }
}